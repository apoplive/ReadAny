import type { Book } from "../types";
import { getPlatformService } from "./platform";

export type BookExternalSource = "douban" | "goodreads" | "weread";

export interface BookExternalReview {
  id: string;
  author?: string;
  content: string;
  createdAt?: number;
  rating?: number;
  url?: string;
}

export interface BookExternalRating {
  source: BookExternalSource;
  score: number;
  maxScore: number;
  count?: number;
  label?: string;
  url?: string;
  reviews: BookExternalReview[];
}

export interface BookExternalInfo {
  ratings: BookExternalRating[];
  authorBio?: string;
  fetchedAt: number;
}

export interface FetchBookExternalInfoOptions {
  forceRefresh?: boolean;
}

export function buildBookExternalSearchUrl(
  source: BookExternalSource,
  title: string,
  author = "",
): string {
  const query = [title.trim(), author.trim()].filter(Boolean).join(" ");
  const encoded = encodeURIComponent(query);
  switch (source) {
    case "douban":
      return `https://search.douban.com/book/subject_search?search_text=${encoded}`;
    case "goodreads":
      return `https://www.goodreads.com/search?q=${encoded}`;
    case "weread":
      return `https://weread.qq.com/web/search/books?keyword=${encoded}`;
  }
}

const CACHE_PREFIX = "readany.book-external-info.v3";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_REVIEWS_PER_SOURCE = 3;
const MAX_REVIEW_LENGTH = 320;

type UnknownRecord = Record<string, unknown>;

interface DoubanCandidate {
  id: string;
  title: string;
  abstract: string;
  url: string;
  score: number;
  count: number;
}

interface DoubanMobileCandidate {
  target?: {
    id?: string | number;
    title?: string;
    abstract?: string;
    card_subtitle?: string;
    rating?: {
      value?: number;
      count?: number;
    };
  };
}

interface GoodreadsCandidate {
  bookId?: string;
  bookUrl?: string;
  title?: string;
  bookTitleBare?: string;
  avgRating?: string | number;
  ratingsCount?: number;
  author?: { name?: string };
}

interface WereadCandidate {
  bookInfo?: {
    bookId?: string;
    title?: string;
    author?: string;
    deepLink?: string;
    readerLink?: string;
    newRating?: number;
    newRatingCount?: number;
    newRatingDetail?: { title?: string };
  };
}

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : "";
    })
    .replace(/&#(\d+);/g, (_, decimal: string) => {
      const codePoint = Number.parseInt(decimal, 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function cleanHtmlText(value: string, maxLength?: number): string {
  let text = value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/<\/(p|div|li|blockquote|h[1-6])>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  text = decodeHtmlEntities(text).replace(/\s+/g, " ").trim();
  if (maxLength && text.length > maxLength) {
    return `${text.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return text;
}

function normalizeTitle(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\[(（【][^\])）】]*[\])）】]/g, " ")
    .replace(/\s*[:：]\s*.*$/, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function normalizeWords(value: string): string[] {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function normalizeAuthor(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function titleSimilarity(queryTitle: string, candidateTitle: string): number {
  const query = normalizeTitle(queryTitle);
  const candidate = normalizeTitle(candidateTitle);
  if (!query || !candidate) return 0;
  if (query === candidate) return 100;

  if (candidate.includes(query) || query.includes(candidate)) {
    const ratio =
      Math.min(query.length, candidate.length) / Math.max(query.length, candidate.length);
    return 72 + ratio * 18;
  }

  const queryWords = normalizeWords(queryTitle);
  const candidateWords = normalizeWords(candidateTitle);
  if (!queryWords.length || !candidateWords.length) return 0;
  const candidateSet = new Set(candidateWords);
  const overlap = queryWords.filter((word) => candidateSet.has(word)).length;
  return (overlap / Math.max(queryWords.length, candidateWords.length)) * 62;
}

function authorSimilarity(queryAuthor: string, candidateAuthor: string): number {
  const query = normalizeAuthor(queryAuthor);
  const candidate = normalizeAuthor(candidateAuthor);
  if (!query || !candidate) return 0;
  if (query === candidate) return 24;
  if (candidate.includes(query) || query.includes(candidate)) return 16;
  const queryWords = normalizeWords(queryAuthor).filter((word) => word.length > 1);
  const candidateWords = normalizeWords(candidateAuthor).filter((word) => word.length > 1);
  const candidateSet = new Set(candidateWords);
  return queryWords.some((word) => candidateSet.has(word)) ? 12 : 0;
}

function rankCandidate<T>(
  book: Book,
  candidates: T[],
  getTitle: (candidate: T) => string,
  getAuthor: (candidate: T) => string,
): T | null {
  let best: T | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const titleScore = titleSimilarity(book.meta.title, getTitle(candidate));
    if (titleScore < 20) continue;
    const score = titleScore + authorSimilarity(book.meta.author, getAuthor(candidate));
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

function extractAssignedJson(html: string, marker: string): unknown {
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const start = html.indexOf("{", markerIndex + marker.length);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, index + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractNextData(html: string): unknown {
  const match = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function uniqueReviews(reviews: BookExternalReview[]): BookExternalReview[] {
  const seen = new Set<string>();
  const result: BookExternalReview[] = [];
  for (const review of reviews) {
    const key = review.content.toLowerCase();
    if (!review.content || seen.has(key)) continue;
    seen.add(key);
    result.push(review);
    if (result.length >= MAX_REVIEWS_PER_SOURCE) break;
  }
  return result;
}

function parseDoubanCandidates(html: string): DoubanCandidate[] {
  const data = extractAssignedJson(html, "window.__DATA__");
  if (!isRecord(data) || !Array.isArray(data.items)) return [];
  return data.items.flatMap((item): DoubanCandidate[] => {
    if (!isRecord(item) || typeof item.url !== "string" || !item.url.includes("/subject/")) {
      return [];
    }
    const rating = isRecord(item.rating) ? item.rating : {};
    const score = typeof rating.value === "number" ? rating.value : Number(rating.value);
    const count = typeof rating.count === "number" ? rating.count : Number(rating.count);
    return [
      {
        id: String(item.id ?? item.url),
        title: typeof item.title === "string" ? item.title : "",
        abstract: typeof item.abstract === "string" ? item.abstract : "",
        url: item.url,
        score: Number.isFinite(score) ? score : 0,
        count: Number.isFinite(count) ? count : 0,
      },
    ];
  });
}

function parseDoubanAuthorBio(html: string): string | undefined {
  const markerIndex = html.indexOf("作者简介");
  if (markerIndex < 0) return undefined;
  const afterMarker = html.slice(markerIndex);
  const intro = afterMarker.match(
    /<div[^>]*class=["'][^"']*\bintro\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
  );
  if (!intro?.[1]) return undefined;
  return cleanHtmlText(intro[1], 1200) || undefined;
}

function parseDoubanReviews(html: string): BookExternalReview[] {
  const blocks = html.split(/<li[^>]*class=["'][^"']*comment-item[^"']*["'][^>]*>/i).slice(1);
  const reviews = blocks.flatMap((block, index): BookExternalReview[] => {
    const contentBlock = block.match(
      /<p[^>]*class=["'][^"']*comment-content[^"']*["'][^>]*>([\s\S]*?)<\/p>/i,
    )?.[1];
    if (!contentBlock) return [];
    const shortContent = contentBlock.match(
      /<span[^>]*class=["'][^"']*\bshort\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
    )?.[1];
    const content = cleanHtmlText(shortContent ?? contentBlock, MAX_REVIEW_LENGTH);
    if (!content) return [];
    const author = block.match(
      /<span[^>]*class=["'][^"']*comment-info[^"']*["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i,
    )?.[1];
    const date = block.match(
      /<a[^>]*class=["'][^"']*comment-time[^"']*["'][^>]*>([\s\S]*?)<\/a>/i,
    )?.[1];
    const parsedDate = date ? Date.parse(cleanHtmlText(date)) : Number.NaN;
    return [
      {
        id: `douban-${index}`,
        author: author ? cleanHtmlText(author) : undefined,
        content,
        createdAt: Number.isFinite(parsedDate) ? parsedDate : undefined,
      },
    ];
  });
  return uniqueReviews(reviews);
}

function parseGoodreadsReviews(html: string): BookExternalReview[] {
  const data = extractNextData(html);
  if (!isRecord(data)) return [];
  const props = isRecord(data.props) ? data.props : null;
  const pageProps = props && isRecord(props.pageProps) ? props.pageProps : null;
  const state = pageProps && isRecord(pageProps.apolloState) ? pageProps.apolloState : null;
  if (!state) return [];

  const reviews: (BookExternalReview & { likeCount: number })[] = [];
  for (const value of Object.values(state)) {
    if (!isRecord(value) || value.__typename !== "Review" || typeof value.text !== "string")
      continue;
    const content = cleanHtmlText(value.text, MAX_REVIEW_LENGTH);
    if (!content) continue;
    const creatorRef = isRecord(value.creator) ? value.creator.__ref : undefined;
    const creator =
      typeof creatorRef === "string" && isRecord(state[creatorRef]) ? state[creatorRef] : null;
    const createdAt = typeof value.createdAt === "number" ? value.createdAt : undefined;
    reviews.push({
      id: typeof value.id === "string" ? value.id : `goodreads-${reviews.length}`,
      author: creator && typeof creator.name === "string" ? creator.name : undefined,
      content,
      createdAt,
      rating: typeof value.rating === "number" ? value.rating : undefined,
      likeCount: typeof value.likeCount === "number" ? value.likeCount : 0,
    });
  }
  reviews.sort((left, right) => right.likeCount - left.likeCount);
  return uniqueReviews(reviews);
}

export function parseDoubanSearchHtml(html: string, book: Book): BookExternalRating | null {
  const candidate = rankCandidate(
    book,
    parseDoubanCandidates(html),
    (item) => item.title,
    (item) => item.abstract,
  );
  if (!candidate || candidate.score <= 0) return null;
  return {
    source: "douban",
    score: candidate.score,
    maxScore: 10,
    count: candidate.count || undefined,
    url: candidate.url,
    reviews: [],
  };
}

export function parseDoubanMobileSearchJson(json: string, book: Book): BookExternalRating | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.subjects) || !Array.isArray(parsed.subjects.items)) {
    return null;
  }
  const candidates = parsed.subjects.items
    .map((entry) => (isRecord(entry) ? (entry as DoubanMobileCandidate) : null))
    .filter((entry): entry is DoubanMobileCandidate => Boolean(entry?.target?.id));
  const ratedCandidates = candidates.filter((item) => Number(item.target?.rating?.value) > 0);
  const candidate = rankCandidate(
    book,
    ratedCandidates.length ? ratedCandidates : candidates,
    (item) => item.target?.title || "",
    (item) => item.target?.card_subtitle || item.target?.abstract || "",
  )?.target;
  if (!candidate?.id) return null;
  const score = Number(candidate.rating?.value);
  if (!Number.isFinite(score) || score <= 0) return null;
  const count = Number(candidate.rating?.count);
  return {
    source: "douban",
    score,
    maxScore: 10,
    count: Number.isFinite(count) && count > 0 ? count : undefined,
    url: `https://book.douban.com/subject/${candidate.id}/`,
    reviews: [],
  };
}

function parseDoubanMobileReviewsJson(json: string): BookExternalReview[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.reviews)) return [];
  return uniqueReviews(
    parsed.reviews.flatMap((entry, index): BookExternalReview[] => {
      if (!isRecord(entry) || typeof entry.abstract !== "string") return [];
      const content = cleanHtmlText(entry.abstract, MAX_REVIEW_LENGTH);
      if (!content) return [];
      const user = isRecord(entry.user) ? entry.user : null;
      const parsedDate =
        typeof entry.create_time === "string" ? Date.parse(entry.create_time) : Number.NaN;
      return [
        {
          id: String(entry.id ?? `douban-${index}`),
          author: user && typeof user.name === "string" ? user.name : undefined,
          content,
          createdAt: Number.isFinite(parsedDate) ? parsedDate : undefined,
          rating: isRecord(entry.rating) ? Number(entry.rating.value) || undefined : undefined,
          url: typeof entry.url === "string" ? entry.url : undefined,
        },
      ];
    }),
  );
}

export function parseGoodreadsSearchJson(json: string, book: Book): BookExternalRating | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const candidates = parsed.filter(isRecord) as GoodreadsCandidate[];
  const candidate = rankCandidate(
    book,
    candidates,
    (item) => item.bookTitleBare || item.title || "",
    (item) => item.author?.name || "",
  );
  if (!candidate) return null;
  const score = Number(candidate.avgRating);
  if (!Number.isFinite(score) || score <= 0) return null;
  const url = candidate.bookUrl
    ? candidate.bookUrl.startsWith("http")
      ? candidate.bookUrl
      : `https://www.goodreads.com${candidate.bookUrl}`
    : undefined;
  return {
    source: "goodreads",
    score,
    maxScore: 5,
    count: typeof candidate.ratingsCount === "number" ? candidate.ratingsCount : undefined,
    url,
    reviews: [],
  };
}

export function parseWereadSearchJson(json: string, book: Book): BookExternalRating | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.books)) return null;
  const candidates = parsed.books
    .map((entry) =>
      isRecord(entry) && isRecord(entry.bookInfo) ? (entry as WereadCandidate) : null,
    )
    .filter((entry): entry is WereadCandidate => Boolean(entry));
  const candidate = rankCandidate(
    book,
    candidates,
    (item) => item.bookInfo?.title || "",
    (item) => item.bookInfo?.author || "",
  );
  const info = candidate?.bookInfo;
  if (!info || typeof info.newRating !== "number" || info.newRating <= 0) return null;
  return {
    source: "weread",
    score: info.newRating / 100,
    maxScore: 10,
    count: typeof info.newRatingCount === "number" ? info.newRatingCount : undefined,
    label: info.newRatingDetail?.title,
    url: info.readerLink || info.deepLink,
    reviews: [],
  };
}

async function fetchText(url: string, headers?: Record<string, string>): Promise<string> {
  const response = await getPlatformService().fetch(url, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    headers: {
      Accept: "application/json,text/html,application/xhtml+xml",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0",
      ...headers,
    },
  });
  if (!response.ok) throw new Error(`Request failed with status ${response.status}`);
  return response.text();
}

async function fetchDoubanMobileInfo(
  book: Book,
): Promise<{ rating: BookExternalRating; authorBio?: string } | null> {
  const queries = [book.meta.title, [book.meta.title, book.meta.author].filter(Boolean).join(" ")]
    .map((value) => value.trim())
    .filter((value, index, values) => value && values.indexOf(value) === index);
  let rating: BookExternalRating | null = null;
  for (const query of queries) {
    const searchUrl = `https://m.douban.com/rexxar/api/v2/search/subjects?q=${encodeURIComponent(query)}&type=book`;
    rating = parseDoubanMobileSearchJson(
      await fetchText(searchUrl, { Referer: "https://m.douban.com/" }),
      book,
    );
    if (rating?.url) break;
  }
  if (!rating?.url) return null;

  const subjectId = rating.url.match(/\/subject\/(\d+)\//)?.[1];
  if (!subjectId) return { rating };

  try {
    const baseUrl = `https://m.douban.com/rexxar/api/v2/book/${subjectId}`;
    const headers = { Referer: "https://m.douban.com/" };
    const [detailText, reviewsText] = await Promise.all([
      fetchText(baseUrl, headers),
      fetchText(`${baseUrl}/reviews?count=3&start=0`, headers).catch(() => ""),
    ]);
    const detail = JSON.parse(detailText) as unknown;
    const detailRating =
      isRecord(detail) && isRecord(detail.rating) ? Number(detail.rating.value) : Number.NaN;
    const detailCount =
      isRecord(detail) && isRecord(detail.rating) ? Number(detail.rating.count) : Number.NaN;
    return {
      rating: {
        ...rating,
        score: Number.isFinite(detailRating) && detailRating > 0 ? detailRating : rating.score,
        count: Number.isFinite(detailCount) && detailCount > 0 ? detailCount : rating.count,
        reviews: parseDoubanMobileReviewsJson(reviewsText),
      },
      authorBio:
        isRecord(detail) && typeof detail.author_intro === "string" && detail.author_intro.trim()
          ? detail.author_intro.trim()
          : undefined,
    };
  } catch {
    return { rating };
  }
}

async function fetchDoubanInfo(
  book: Book,
): Promise<{ rating: BookExternalRating; authorBio?: string } | null> {
  try {
    const mobileInfo = await fetchDoubanMobileInfo(book);
    if (mobileInfo) return mobileInfo;
  } catch {
    // Fall back to the desktop pages when Douban's mobile API is unavailable.
  }
  const searchUrl = `https://search.douban.com/book/subject_search?search_text=${encodeURIComponent(book.meta.title)}`;
  const searchHtml = await fetchText(searchUrl);
  const rating = parseDoubanSearchHtml(searchHtml, book);
  if (!rating?.url) return null;

  try {
    const detailHtml = await fetchText(rating.url);
    return {
      rating: { ...rating, reviews: parseDoubanReviews(detailHtml) },
      authorBio: parseDoubanAuthorBio(detailHtml),
    };
  } catch {
    return { rating };
  }
}

async function fetchGoodreadsInfo(book: Book): Promise<BookExternalRating | null> {
  const queries = [book.meta.title, [book.meta.title, book.meta.author].filter(Boolean).join(" ")]
    .map((value) => value.trim())
    .filter((value, index, values) => value && values.indexOf(value) === index);
  let rating: BookExternalRating | null = null;
  for (const query of queries) {
    const url = `https://www.goodreads.com/book/auto_complete?format=json&q=${encodeURIComponent(query)}`;
    rating = parseGoodreadsSearchJson(await fetchText(url), book);
    if (rating) break;
  }
  if (!rating?.url) return rating;

  try {
    const pageHtml = await fetchText(rating.url);
    return { ...rating, reviews: parseGoodreadsReviews(pageHtml) };
  } catch {
    return rating;
  }
}

async function fetchWereadInfo(book: Book): Promise<BookExternalRating | null> {
  const queries = [book.meta.title, [book.meta.title, book.meta.author].filter(Boolean).join(" ")]
    .map((value) => value.trim())
    .filter((value, index, values) => value && values.indexOf(value) === index);
  for (const query of queries) {
    const url = `https://weread.qq.com/web/search/global?keyword=${encodeURIComponent(query)}&maxIdx=0&fragmentSize=120&count=5`;
    const rating = parseWereadSearchJson(await fetchText(url), book);
    if (rating) return rating;
  }
  return null;
}

function cacheKey(book: Book): string {
  return `${CACHE_PREFIX}:${book.id}`;
}

async function readCache(book: Book): Promise<BookExternalInfo | null> {
  try {
    const raw = await getPlatformService().kvGetItem(cacheKey(book));
    if (!raw) return null;
    const value = JSON.parse(raw) as unknown;
    if (!isRecord(value) || !Array.isArray(value.ratings) || typeof value.fetchedAt !== "number") {
      return null;
    }
    return value as unknown as BookExternalInfo;
  } catch {
    return null;
  }
}

async function writeCache(book: Book, info: BookExternalInfo): Promise<void> {
  try {
    await getPlatformService().kvSetItem(cacheKey(book), JSON.stringify(info));
  } catch {
    // External metadata is best-effort and must never break book details.
  }
}

export async function fetchBookExternalInfo(
  book: Book,
  options: FetchBookExternalInfoOptions = {},
): Promise<BookExternalInfo> {
  const cached = await readCache(book);
  if (!options.forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }

  const [doubanResult, goodreadsResult, wereadResult] = await Promise.allSettled([
    fetchDoubanInfo(book),
    fetchGoodreadsInfo(book),
    fetchWereadInfo(book),
  ]);

  const douban = doubanResult.status === "fulfilled" ? doubanResult.value : null;
  const goodreads = goodreadsResult.status === "fulfilled" ? goodreadsResult.value : null;
  const weread = wereadResult.status === "fulfilled" ? wereadResult.value : null;
  const ratings = [douban?.rating, goodreads, weread].filter(
    (rating): rating is BookExternalRating => Boolean(rating),
  );

  if (ratings.length === 0 && cached?.ratings.length) return cached;

  const info: BookExternalInfo = {
    ratings,
    authorBio: douban?.authorBio,
    fetchedAt: Date.now(),
  };
  await writeCache(book, info);
  return info;
}

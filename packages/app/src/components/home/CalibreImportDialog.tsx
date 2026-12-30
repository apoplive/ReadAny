import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { resolveDesktopDataPath } from "@/lib/storage/desktop-library-root";
import { useLibraryStore } from "@/stores/library-store";
import { useBookSourceBrowser } from "@readany/core/hooks";
import {
  type BookSourceBook,
  type BookSourceErrorReason,
  createCalibreWebSourceAdapter,
  toBookSourceError,
} from "@readany/core/import/book-source";
import { getPlatformService } from "@readany/core/services";
import { invoke } from "@tauri-apps/api/core";
import { join, tempDir } from "@tauri-apps/api/path";
import { mkdir, remove, writeFile } from "@tauri-apps/plugin-fs";
import { Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

interface CalibreCredentials {
  address: string;
  username: string;
  password: string;
}

function calibreErrorMessage(
  t: ReturnType<typeof useTranslation>["t"],
  reason: BookSourceErrorReason,
): string {
  const messages: Record<BookSourceErrorReason, string> = {
    url: t("library.calibre.invalidUrl", "Enter a valid calibre-web server URL."),
    credentials: t(
      "library.calibre.badCredentials",
      "Sign-in was refused. Check your username and password.",
    ),
    permission: t(
      "library.calibre.noDownloads",
      "Enable Allow Downloads for this account in calibre-web.",
    ),
    feed: t("library.calibre.badFeed", "The server did not return a valid OPDS catalog."),
    link: t("library.calibre.badLink", "The link does not belong to this server."),
    download: t("library.calibre.badDownload", "The server did not return an EPUB file."),
    upload: t(
      "library.calibre.uploadFailed",
      "The server rejected this upload. Check the file format and account upload permission.",
    ),
    size: t(
      "library.opds.tooLarge",
      "The file is larger than 300 MB and cannot be imported directly.",
    ),
    quota: t("library.opds.requestFailed", "The request failed. Try again later."),
    blocked: t("library.opds.requestFailed", "The request failed. Try again later."),
    http: t(
      "library.calibre.requestFailed",
      "The request failed. Check the server address and connection.",
    ),
  };
  return messages[reason];
}

export function CalibreImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const importBooks = useLibraryStore((state) => state.importBooks);
  const books = useLibraryStore((state) => state.books);
  const [address, setAddress] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const canRemember = navigator.userAgent.includes("Macintosh");
  const [readingKeychain, setReadingKeychain] = useState(canRemember);
  const [remember, setRemember] = useState(false);
  const [saved, setSaved] = useState(false);
  const [keychainError, setKeychainError] = useState(false);
  const [query, setQuery] = useState("");
  const [localBusy, setLocalBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [showUploads, setShowUploads] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [uploadedIds, setUploadedIds] = useState<Set<string>>(new Set());
  const active = useRef<AbortController | null>(null);
  const {
    adapter,
    page,
    busy: browsing,
    errorReason,
    connect: connectSource,
    search: searchSource,
    next,
    download,
    clearError,
  } = useBookSourceBrowser();
  const busy = localBusy || browsing || importing || uploadingId !== null;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const displayedError = error || (errorReason ? calibreErrorMessage(t, errorReason) : "");

  useEffect(() => () => active.current?.abort(), []);

  useEffect(() => {
    if (!canRemember) return;
    let cancelled = false;
    void invoke<CalibreCredentials | null>("load_calibre_credentials")
      .then((credentials) => {
        if (cancelled || !credentials) return;
        setAddress(credentials.address);
        setUsername(credentials.username);
        setPassword(credentials.password);
        setRemember(true);
        setSaved(true);
      })
      .catch(() => {
        if (!cancelled) setKeychainError(true);
      })
      .finally(() => {
        if (!cancelled) setReadingKeychain(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canRemember]);

  const run = async (work: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLocalBusy(true);
    setError("");
    try {
      await work(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(calibreErrorMessage(t, toBookSourceError(cause).reason));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setLocalBusy(false);
    }
  };

  const load = async () => {
    setError("");
    clearError();
    const nextAdapter = createCalibreWebSourceAdapter(address, username.trim(), password);
    const connected = await connectSource(nextAdapter);
    if (!connected) return;
    if (canRemember && (remember || saved)) {
      try {
        await invoke("set_calibre_credentials", {
          credentials: remember
            ? { address: nextAdapter.sourceUrl, username: username.trim(), password }
            : null,
        });
        setSaved(remember);
        setKeychainError(false);
      } catch {
        setKeychainError(true);
      }
    }
  };

  const forget = () =>
    run(async (signal) => {
      try {
        await invoke("set_calibre_credentials", { credentials: null });
        if (signal.aborted) return;
        setSaved(false);
        setRemember(false);
        setAddress("");
        setUsername("");
        setPassword("");
        setKeychainError(false);
      } catch {
        if (!signal.aborted) setKeychainError(true);
      }
    });

  const connecting = busy || readingKeychain;

  const importBook = async (book: BookSourceBook) => {
    if (busyRef.current || !adapter) return;
    const item = book.downloads[0];
    if (!item) return;
    setImporting(true);
    setError("");
    clearError();
    const downloaded = await download(book, item);
    if (!downloaded) {
      setImporting(false);
      return;
    }
    try {
      const workspace = await join(await tempDir(), "readany-calibre-import", crypto.randomUUID());
      await mkdir(workspace, { recursive: true });
      try {
        const filename = Array.from(book.title.replace(/[\\/:*?"<>|%\p{Cc}]/gu, "_"))
          .slice(0, 56)
          .join("");
        const path = await join(workspace, `${filename}.epub`);
        await writeFile(path, downloaded.bytes);
        const result = await importBooks([path]);
        const local = result.imported[0] ?? result.skippedDuplicates[0]?.existingBook;
        if (!local) {
          setError(t("library.calibre.importFailed", "ReadAny could not import this EPUB."));
          return;
        }
        const key = `calibre-import:${JSON.stringify([adapter.sourceUrl, username.trim(), book.id])}`;
        await getPlatformService()
          .kvSetItem(key, local.id)
          .catch(() => {});
        setImported((previous) => new Set(previous).add(book.id));
        toast.success(
          t("library.importResultSummary", {
            imported: result.imported.length,
            skipped: result.skippedDuplicates.length,
            failed: result.failures.length,
          }),
        );
      } finally {
        await remove(workspace, { recursive: true }).catch(() => {});
      }
    } catch (cause) {
      setError(calibreErrorMessage(t, toBookSourceError(cause).reason));
    } finally {
      setImporting(false);
    }
  };

  const uploadLocalBook = async (book: (typeof books)[number]) => {
    if (!adapter?.upload || busyRef.current) return;
    setUploadingId(book.id);
    setError("");
    try {
      const path = await resolveDesktopDataPath(book.filePath);
      const bytes = await getPlatformService().readFile(path);
      await adapter.upload({
        bytes,
        filename: `${book.meta.title || book.id}.${book.format}`,
        format: book.format,
      });
      setUploadedIds((previous) => new Set(previous).add(book.id));
      toast.success(t("library.calibre.uploadedOne", "Uploaded to calibre-web"));
    } catch (cause) {
      setError(calibreErrorMessage(t, toBookSourceError(cause).reason));
    } finally {
      setUploadingId(null);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("library.calibre.title", "Import from calibre-web")}</DialogTitle>
          <DialogDescription>
            {t(
              "library.calibre.description",
              "Browse and import EPUB books without changing your sync settings.",
            )}
          </DialogDescription>
        </DialogHeader>
        {!page ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void load();
            }}
          >
            <Input
              aria-label={t("library.calibre.address", "Server URL")}
              placeholder="https://books.example.com"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              disabled={connecting}
              required
            />
            <Input
              aria-label={t("library.calibre.username", "Username")}
              placeholder={t("library.calibre.username", "Username")}
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              disabled={connecting}
            />
            <PasswordInput
              aria-label={t("library.calibre.password", "Password")}
              placeholder={t("library.calibre.password", "Password")}
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={connecting}
            />
            {canRemember && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(event) => setRemember(event.target.checked)}
                    disabled={connecting}
                  />
                  {t("library.calibre.remember", "Remember this server in macOS Keychain")}
                </label>
                {(saved || keychainError) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={connecting}
                    onClick={() => void forget()}
                  >
                    {t("library.calibre.forget", "Forget saved server")}
                  </Button>
                )}
              </div>
            )}
            {address.trim().toLowerCase().startsWith("http://") && (
              <p className="text-sm text-muted-foreground">
                {t(
                  "library.calibre.insecure",
                  "This HTTP connection does not encrypt your credentials. Prefer HTTPS.",
                )}
              </p>
            )}
            <Button type="submit" disabled={connecting || !address.trim()}>
              {t("library.webdavImportConnectAndBrowse", "Connect and browse")}
            </Button>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setShowUploads((value) => !value)}
              >
                <Upload className="size-4" />
                {showUploads
                  ? t("library.calibre.hideUploads", "Hide library books")
                  : t("library.calibre.showUploads", "Upload local library books")}
              </Button>
              {showUploads && (
                <span className="text-xs text-muted-foreground">
                  {t("library.calibre.uploadHint", "Choose a local book to upload to this server.")}
                </span>
              )}
            </div>
            {showUploads && (
              <div className="max-h-52 space-y-2 overflow-auto rounded-lg border p-2">
                {books.length === 0 ? (
                  <p className="py-3 text-center text-sm text-muted-foreground">
                    {t("library.calibre.noLocalBooks", "Your local library is empty.")}
                  </p>
                ) : (
                  books.map((book) => (
                    <div
                      key={book.id}
                      className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{book.meta.title}</div>
                        <div className="text-xs uppercase text-muted-foreground">{book.format}</div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy || uploadedIds.has(book.id)}
                        onClick={() => void uploadLocalBook(book)}
                      >
                        {uploadedIds.has(book.id)
                          ? t("library.calibre.uploaded", "Uploaded")
                          : uploadingId === book.id
                            ? t("library.calibre.uploading", "Uploading…")
                            : t("library.calibre.upload", "Upload")}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            )}
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setError("");
                clearError();
                void searchSource(query);
              }}
            >
              <Input
                aria-label={t("library.calibre.search", "Search")}
                placeholder={t("library.calibre.search", "Search")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                disabled={busy}
              />
              <Button type="submit" disabled={busy}>
                {t("library.calibre.search", "Search")}
              </Button>
            </form>
            <div className="max-h-[45vh] space-y-2 overflow-auto">
              {page?.books.length === 0 && (
                <p className="py-3 text-sm text-muted-foreground">
                  {t("library.calibre.empty", "No EPUB books found on this page.")}
                </p>
              )}
              {page?.books.map((book) => (
                <div
                  key={`${book.id}:${book.downloads[0]?.href}`}
                  className="flex items-center justify-between gap-3 rounded-md border p-2"
                >
                  <div className="min-w-0">
                    <div className="break-words font-medium">{book.title}</div>
                    <div className="break-words text-sm text-muted-foreground">{book.author}</div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || imported.has(book.id)}
                    onClick={() => void importBook(book)}
                  >
                    {imported.has(book.id)
                      ? t("library.calibre.added", "In library")
                      : t("library.calibre.import", "Import EPUB")}
                  </Button>
                </div>
              ))}
            </div>
            {page?.next && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setError("");
                  clearError();
                  void next();
                }}
              >
                {t("library.calibre.next", "Next page")}
              </Button>
            )}
          </>
        )}
        {connecting && (
          <output className="text-sm text-muted-foreground">
            {t("library.calibre.working", "Working…")}
          </output>
        )}
        {keychainError && (
          <p role="alert" className="text-sm text-destructive">
            {t(
              "library.calibre.keychainError",
              "Could not access macOS Keychain. You can still connect without saving the server.",
            )}
          </p>
        )}
        {displayedError && (
          <p role="alert" className="text-sm text-destructive">
            {displayedError}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

import {
  getCharacterNameTerms,
  isCharacterAppearanceVerified,
} from "@readany/core/services/character-lens-service";
import type {
  CharacterAppearance,
  CharacterLensCardClue,
  CharacterLensCardDetails,
  CharacterLensCardSummary,
  CharacterLensProfile,
} from "@readany/core/types";
import { MapPin, UserRound, X } from "lucide-react";
import { useTranslation } from "react-i18next";

interface CharacterLensPopoverProps {
  profile: CharacterLensProfile;
  summary?: CharacterLensCardSummary;
  details?: CharacterLensCardDetails;
  position: { x: number; y: number };
  onNavigate?: (appearance: CharacterAppearance) => void;
  onClose: () => void;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getChapterLabel(title: string, fallback: string): string {
  const normalizedTitle = title.trim();
  if (!normalizedTitle) return fallback;
  if (/^第\s*[0-9一二三四五六七八九十百零〇两]+\s*章|^chapter\s*\d+/i.test(normalizedTitle)) {
    return normalizedTitle;
  }
  return `${fallback} · ${normalizedTitle}`;
}

function HighlightedExcerpt({ profile, text }: { profile: CharacterLensProfile; text: string }) {
  const terms = getCharacterNameTerms(profile);
  if (!terms.length) return <>{text}</>;
  const termKeys = new Set(terms.map((term) => term.toLocaleLowerCase()));
  const matcher = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "giu");
  return (
    <>
      {text.split(matcher).map((part, index) =>
        termKeys.has(part.toLocaleLowerCase()) ? (
          <mark
            key={`${index}-${part}`}
            className="rounded-sm bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-500/30"
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

function ClueRows({ clues }: { clues: CharacterLensCardClue[] }) {
  return (
    <div className="space-y-1.5">
      {clues.map((clue) => (
        <p
          key={clue.id}
          className="line-clamp-2 text-xs leading-5 text-muted-foreground"
          title={clue.excerpt}
        >
          第 {clue.sectionIndex + 1} 章 · {clue.text}
        </p>
      ))}
    </div>
  );
}

export function CharacterLensPopover({
  profile,
  summary,
  details,
  position,
  onNavigate,
  onClose,
}: CharacterLensPopoverProps) {
  const { t } = useTranslation();
  const appearances = profile.appearances.filter((appearance) =>
    isCharacterAppearanceVerified(profile, appearance),
  );
  const hasDetails = Boolean(
    details &&
      (details.aliases.length > 0 ||
        details.identityClues.length > 0 ||
        details.relationClues.length > 0 ||
        details.historyClues.length > 0),
  );
  return (
    <div
      className="fixed z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background shadow-xl"
      style={{ left: position.x, top: position.y }}
    >
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-start gap-2">
          <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{profile.name}</div>
            {profile.aliases.length > 0 && (
              <div className="truncate text-[11px] text-muted-foreground">
                {profile.aliases.join(" · ")}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="max-h-80 overflow-y-auto px-4 py-3">
        {summary ? (
          <div className="space-y-2 border-b border-border/70 pb-3">
            <p className="text-sm font-medium text-foreground">{summary.resolutionLine}</p>
            {summary.identityLine && (
              <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                {summary.identityLine}
              </p>
            )}
            {summary.relationLine && (
              <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                {summary.relationLine}
              </p>
            )}
            {summary.candidates.length > 0 && summary.status !== "confirmed" && (
              <p className="text-xs text-muted-foreground">
                {summary.candidates.map((candidate) => candidate.name).join(" / ")}
              </p>
            )}
            {summary.oldClues.slice(0, 2).map((clue) => (
              <p
                key={clue.id}
                className="line-clamp-2 text-xs leading-5 text-muted-foreground"
                title={clue.excerpt}
              >
                {clue.text}
              </p>
            ))}
          </div>
        ) : null}
        <details className="pt-3" open={!summary}>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
            {t("characterLens.details", "人物详情")}
          </summary>
          {details && hasDetails ? (
            <div className="mt-3 space-y-3">
              {(details.aliases.length > 0 ||
                details.identityClues.length > 0 ||
                !!profile.identity) && (
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                    {t("characterLens.identityAndAliases", "身份与别名")}
                  </div>
                  {details.aliases.length > 0 && (
                    <p className="mb-1 text-xs leading-5 text-foreground">
                      {details.aliases.join(" · ")}
                    </p>
                  )}
                  {details.identityClues.length > 0 ? (
                    <ClueRows clues={details.identityClues} />
                  ) : profile.identity ? (
                    <p className="whitespace-pre-wrap text-xs leading-5 text-foreground">
                      {profile.identity}
                    </p>
                  ) : null}
                </div>
              )}
              {details.relationClues.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                    {t("characterLens.relations", "关系")}
                  </div>
                  <ClueRows clues={details.relationClues} />
                </div>
              )}
              {details.historyClues.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">
                    {t("characterLens.history", "历史说法与更正")}
                  </summary>
                  <div className="mt-2">
                    <ClueRows clues={details.historyClues} />
                  </div>
                </details>
              )}
            </div>
          ) : (
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-foreground">
              {profile.identity || t("characterLens.noIdentity", "暂无身份说明")}
            </p>
          )}
          <div className="mt-4 border-t border-border/70 pt-3">
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              {t("characterLens.appearances", "出现片段")}
            </div>
            {appearances.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("characterLens.noAppearances", "暂无出现记录")}
              </p>
            ) : (
              <div className="space-y-2">
                {appearances.map((appearance) => (
                  <button
                    key={`${appearance.chapterIndex}-${appearance.mentionId ?? appearance.cfi ?? appearance.chapterTitle}`}
                    type="button"
                    className="flex w-full items-start gap-2 rounded-md px-1 py-1 text-left hover:bg-muted"
                    disabled={!onNavigate}
                    onClick={() => onNavigate?.(appearance)}
                  >
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <div className="text-[10px] text-muted-foreground">
                        {getChapterLabel(
                          appearance.chapterTitle,
                          t("characterLens.chapter", "第 {{index}} 章", {
                            index: appearance.chapterIndex + 1,
                          }),
                        )}
                      </div>
                      <p className="text-xs leading-5 text-foreground">
                        {appearance.excerpt ? (
                          <HighlightedExcerpt profile={profile} text={appearance.excerpt} />
                        ) : (
                          appearance.chapterTitle
                        )}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </details>
      </div>
    </div>
  );
}

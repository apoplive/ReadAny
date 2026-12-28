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
import { useLibraryStore } from "@/stores/library-store";
import {
  type CalibreBook,
  type CalibrePage,
  CalibreWebClient,
  CalibreWebError,
} from "@readany/core/import/calibre-web-client";
import { getPlatformService } from "@readany/core/services";
import { invoke } from "@tauri-apps/api/core";
import { join, tempDir } from "@tauri-apps/api/path";
import { mkdir, remove, writeFile } from "@tauri-apps/plugin-fs";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

interface CalibreCredentials {
  address: string;
  username: string;
  password: string;
}

export function CalibreImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const importBooks = useLibraryStore((state) => state.importBooks);
  const [address, setAddress] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const canRemember = navigator.userAgent.includes("Macintosh");
  const [readingKeychain, setReadingKeychain] = useState(canRemember);
  const [remember, setRemember] = useState(false);
  const [saved, setSaved] = useState(false);
  const [keychainError, setKeychainError] = useState(false);
  const [client, setClient] = useState<CalibreWebClient>();
  const [page, setPage] = useState<CalibrePage>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [imported, setImported] = useState<Set<string>>(new Set());
  const visited = useRef(new Set<string>());
  const active = useRef<AbortController | null>(null);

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
    setBusy(true);
    setError("");
    try {
      await work(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const messages = {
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
        http: t(
          "library.calibre.requestFailed",
          "The request failed. Check the server address and connection.",
        ),
      };
      setError(cause instanceof CalibreWebError ? messages[cause.reason] : messages.http);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const load = async (signal: AbortSignal) => {
    const nextClient = new CalibreWebClient(address, username.trim(), password);
    const firstPage = await nextClient.connect(signal);
    if (signal.aborted) return;
    if (canRemember && (remember || saved)) {
      try {
        await invoke("set_calibre_credentials", {
          credentials: remember
            ? { address: nextClient.base.href, username: username.trim(), password }
            : null,
        });
        if (!signal.aborted) {
          setSaved(remember);
          setKeychainError(false);
        }
      } catch {
        if (!signal.aborted) setKeychainError(true);
      }
    }
    if (signal.aborted) return;
    visited.current.clear();
    setClient(nextClient);
    setPage(firstPage);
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

  const importBook = (current: CalibreWebClient, book: CalibreBook) =>
    run(async (signal) => {
      const bytes = await current.download(book, signal);
      if (signal.aborted) return;
      const workspace = await join(await tempDir(), "readany-calibre-import", crypto.randomUUID());
      await mkdir(workspace, { recursive: true });
      try {
        const filename = Array.from(book.title.replace(/[\\/:*?"<>|%\p{Cc}]/gu, "_"))
          .slice(0, 56)
          .join("");
        const path = await join(workspace, `${filename}.epub`);
        await writeFile(path, bytes);
        if (signal.aborted) return;
        const result = await importBooks([path]);
        const local = result.imported[0] ?? result.skippedDuplicates[0]?.existingBook;
        if (!local) {
          if (signal.aborted) return;
          setError(t("library.calibre.importFailed", "ReadAny could not import this EPUB."));
          return;
        }
        const key = `calibre-import:${JSON.stringify([current.base.href, username.trim(), book.id])}`;
        await getPlatformService()
          .kvSetItem(key, local.id)
          .catch(() => {});
        if (!signal.aborted) setImported((previous) => new Set(previous).add(book.id));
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
    });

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
        {!client ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run(load);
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
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async (signal) => {
                  const result = await client.search(query, signal);
                  if (signal.aborted) return;
                  visited.current.clear();
                  setPage(result);
                });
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
                  key={`${book.id}:${book.downloadUrl}`}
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
                    onClick={() => void importBook(client, book)}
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
                  const href = page.next;
                  if (!href) return;
                  void run(async (signal) => {
                    const result = await client.page(href, signal);
                    if (signal.aborted) return;
                    visited.current.add(href);
                    setPage({
                      ...result,
                      next:
                        result.next && !visited.current.has(result.next) ? result.next : undefined,
                    });
                  });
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
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

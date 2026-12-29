/**
 * Background RSS refresh hook — periodically fetches all subscribed feeds while
 * the app is open, the same way auto-sync runs on an interval. Network + EPUB
 * generation happen off the render path, so the UI never blocks.
 *
 * This is JS-level background (runs while the app is foregrounded). Fetching
 * while the app is fully closed would need OS background tasks, which this
 * project does not currently use.
 */
import { useEffect, useRef } from "react";
import { getFeeds as defaultGetFeeds } from "../db/rss-queries";
import { fetchAllFeeds as defaultFetchAllFeeds } from "../rss/rss-service";
import type { FetchFeedResult } from "../rss/rss-service";

export interface AutoRssOptions {
  /** Minutes between background refreshes. Default 60. */
  intervalMins?: number;
  /** When false, no background refresh is scheduled. Default true. */
  enabled?: boolean;
  /** Called after each background pass (e.g. to reload the feed list). */
  onComplete?: (results: FetchFeedResult[]) => void;
  /** Called on a background failure (non-fatal). */
  onError?: (error: unknown) => void;
}

/** A default runner the app can override for tests. */
type Runner = () => Promise<FetchFeedResult[]>;

const DEFAULT_INTERVAL_MINS = 60;
const STARTUP_DELAY_MS = 20_000;

function withJitter(baseMs: number, jitterMs: number): number {
  return baseMs + Math.floor(Math.random() * jitterMs);
}

export function useAutoRssFetch(options: AutoRssOptions = {}, runner?: Runner) {
  const intervalMins = options.intervalMins ?? DEFAULT_INTERVAL_MINS;
  const enabled = options.enabled ?? true;
  const onCompleteRef = useRef(options.onComplete);
  const onErrorRef = useRef(options.onError);
  onCompleteRef.current = options.onComplete;
  onErrorRef.current = options.onError;

  const runningRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled || intervalMins <= 0) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const intervalMs = intervalMins * 60 * 1000;

    const runOnce = async () => {
      if (cancelled || runningRef.current) return;
      runningRef.current = true;
      try {
        // Skip entirely when there are no subscriptions.
        const feeds = await defaultGetFeeds();
        if (feeds.length === 0) return;
        const results = runner ? await runner() : await defaultFetchAllFeeds();
        onCompleteRef.current?.(results);
      } catch (err) {
        onErrorRef.current?.(err);
      } finally {
        runningRef.current = false;
      }
    };

    const scheduleNext = (delayMs: number) => {
      timerRef.current = setTimeout(async () => {
        if (cancelled) return;
        await runOnce();
        if (!cancelled) {
          scheduleNext(withJitter(intervalMs, Math.min(60_000, Math.floor(intervalMs * 0.1))));
        }
      }, delayMs);
    };

    scheduleNext(withJitter(STARTUP_DELAY_MS, 10_000));

    return () => {
      cancelled = true;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, intervalMins, runner]);
}

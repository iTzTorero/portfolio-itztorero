import { ErrorHandler, Injectable, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { APP_VERSION } from './version';
import { WEB3FORMS_ACCESS_KEY, WEB3FORMS_ENDPOINT } from './web3forms';

/**
 * Error reporting without a backend: the site is static hosting, so unexpected
 * errors are mailed to the owner through the same Web3Forms account the
 * contact form uses. Known limits of that choice:
 *  - Every limit here is per browser (there is no server to enforce a global
 *    one); the Web3Forms monthly quota, shared with the contact form, is the
 *    last backstop.
 *  - If Web3Forms itself rejects or is unreachable, the report of that failure
 *    cannot get out either. The contact form covers that case on the visitor's
 *    side with a prefilled mailto: link.
 *  - A failure before AppComponent is constructed (bootstrap itself) is not
 *    reported: the listeners are not up yet. The prerendered HTML still shows.
 * Accepted on purpose (2026-12-22): the project stays on the free plan, with
 * no backend and no second account to send from.
 */

export const REPORT_WINDOW_MS = 30 * 60 * 1000;
export const REPORT_STORAGE_KEY = 'error-report';
/** After a send that did not go through, wait before trying again. */
export const RETRY_COOLDOWN_MS = 60 * 1000;
const MAX_MESSAGE = 500;
const MAX_STACK = 4000;
const MAX_DETAIL = 1000;

const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|prerender|preview|scrape|monitor|pingdom|gtmetrix|phantom|puppeteer|playwright/i;
const EXTENSION_URL = /(chrome|moz|safari|safari-web|ms-browser|webkit-masked-url)-extension:\/\/|webkit-masked-url:\/\//i;

/** Errors that say nothing about our code: never reported. */
const EXPECTED: RegExp[] = [
  // Cross-origin script with no details, usually injected by an extension.
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  // A tab left open across a deploy asks for a chunk that no longer exists.
  /ChunkLoadError|Loading chunk \S+ failed|dynamically imported module|Importing a module script failed/i,
  // In-app browsers and extensions poking at globals that are not ours.
  /Object Not Found Matching Id|__gCrWeb|webkit\.messageHandlers|instantSearchSDKJSBridge|zaloJSV2/i,
  // The visitor navigated away mid-request.
  /AbortError|The user aborted a request|The operation was aborted/i,
];

/**
 * The visitor's network dropped while loading our own files (translations,
 * projects.json). Says nothing about the code — except for the contact form,
 * where a failed request is exactly what the owner needs to hear about.
 */
const NETWORK: RegExp[] = [
  /Failed to fetch|Load failed|NetworkError|Network request failed|Http failure response for .*: 0 /i,
];

/** Only the live site reports: local development and previews stay quiet. */
export const REPORTING_HOSTS = ['itztorero.dev', 'www.itztorero.dev'];

export const CONTACT_FORM_SOURCE = 'contact-form';

export interface ErrorReport {
  source: string;
  message: string;
  stack: string;
  detail: string;
}

interface ReportState {
  /** Epoch ms of the last report actually sent from this browser. */
  sentAt: number;
  /** Reports dropped by the window since then. */
  suppressed: number;
}

export function describeError(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: error.stack ?? '' };
  }
  if (typeof error === 'string') return { message: error, stack: '' };
  try {
    return { message: JSON.stringify(error) ?? String(error), stack: '' };
  } catch {
    return { message: String(error), stack: '' };
  }
}

export function isNoise(
  message: string,
  stack: string,
  userAgent: string,
  webdriver: boolean,
  source = ''
): boolean {
  if (webdriver || !userAgent || BOT_UA.test(userAgent)) return true;
  if (EXTENSION_URL.test(stack) || EXTENSION_URL.test(message)) return true;
  if (EXPECTED.some((re) => re.test(message))) return true;
  return source !== CONTACT_FORM_SOURCE && NETWORK.some((re) => re.test(message));
}

/** Limiter bookkeeping for one channel that lives only in this page load. */
interface Channel {
  storageKey: string;
  /** Signatures already handled in the current window (sent or counted as suppressed). */
  seen: Set<string>;
  retryAt: number;
  /** Copy of the last state written, used only while localStorage is failing. */
  memoryState: ReportState | null;
  /** True while the stored copy cannot be trusted (last read or write threw). */
  storageBroken: boolean;
}

@Injectable({ providedIn: 'root' })
export class ErrorReportService {
  private isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private listening = false;
  /**
   * The contact form has its own window: a failed lead must not be swallowed
   * because some unrelated error was reported a few minutes earlier.
   */
  private channels = new Map<string, Channel>();

  /** Catches what never reaches Angular's ErrorHandler (code outside the zone). */
  init() {
    if (!this.isBrowser || this.listening) return;
    this.listening = true;
    window.addEventListener('error', (e: ErrorEvent) => {
      // Resource load failures (img, script) also fire 'error' but carry no message.
      if (!e.message && !e.error) return;
      void this.report('window.onerror', e.error ?? e.message, `${e.filename ?? ''}:${e.lineno ?? ''}:${e.colno ?? ''}`);
    });
    window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
      void this.report('unhandledrejection', e.reason);
    });
  }

  /** Never throws: reporting an error must not cause another one. */
  async report(source: string, error: unknown, detail = ''): Promise<boolean> {
    try {
      if (!this.isBrowser || !WEB3FORMS_ACCESS_KEY) return false;
      if (!REPORTING_HOSTS.includes(this.hostname())) return false;

      const { message, stack } = describeError(error);
      if (isNoise(message, stack, navigator.userAgent, navigator.webdriver === true, source)) return false;

      const channel = this.channel(source);

      const signature = `${source}|${message}`;
      const now = Date.now();
      const state = this.readState(channel);
      const inWindow = state !== null && now >= state.sentAt && now - state.sentAt < REPORT_WINDOW_MS;

      if (inWindow) {
        // Counted once per window, so an error in a loop does not inflate the count.
        if (channel.seen.has(signature)) return false;
        channel.seen.add(signature);
        this.writeState(channel, { sentAt: state.sentAt, suppressed: state.suppressed + 1 });
        return false;
      }

      if (now < channel.retryAt) return false;

      // New window: reserve it before sending so a burst cannot slip through.
      channel.seen = new Set([signature]);
      this.writeState(channel, { sentAt: now, suppressed: 0 });

      let sent = false;
      try {
        sent = await this.send(
          {
            source,
            message: message.slice(0, MAX_MESSAGE),
            stack: stack.slice(0, MAX_STACK),
            detail: detail.slice(0, MAX_DETAIL),
          },
          state?.suppressed ?? 0
        );
      } catch {
        sent = false;
      }

      if (!sent) {
        // Nothing reached the owner: give the window back so the next error
        // can try, keeping what was suppressed during the attempt.
        const during = this.readState(channel);
        const lost = during && during.sentAt === now ? during.suppressed : 0;
        this.writeState(channel, { sentAt: state?.sentAt ?? 0, suppressed: (state?.suppressed ?? 0) + lost });
        channel.seen.clear();
        channel.retryAt = Date.now() + RETRY_COOLDOWN_MS;
      }
      return sent;
    } catch {
      return false;
    }
  }

  private async send(report: ErrorReport, suppressed: number): Promise<boolean> {
    const res = await fetch(WEB3FORMS_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        access_key: WEB3FORMS_ACCESS_KEY,
        subject: `[itztorero.dev] Error en ${report.source}: ${report.message.slice(0, 80)}`,
        from_name: 'itztorero.dev · errores',
        source: report.source,
        message: report.message,
        stack: report.stack || '(sin pila)',
        detail: report.detail || '(sin detalle)',
        version: APP_VERSION,
        route: location.pathname,
        language: document.documentElement.lang || navigator.language,
        user_agent: navigator.userAgent,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        online: String(navigator.onLine),
        occurred_at: new Date().toISOString(),
        suppressed_since_last: String(suppressed),
      }),
    });
    if (!res.ok) return false;
    // Web3Forms can answer 200 with `success: false`.
    try {
      return ((await res.json()) as { success?: unknown }).success !== false;
    } catch {
      return true;
    }
  }

  /** Seam for tests, which run on localhost. */
  private hostname(): string {
    return location.hostname;
  }

  private channel(source: string): Channel {
    const storageKey = source === CONTACT_FORM_SOURCE ? `${REPORT_STORAGE_KEY}:${CONTACT_FORM_SOURCE}` : REPORT_STORAGE_KEY;
    let channel = this.channels.get(storageKey);
    if (!channel) {
      channel = { storageKey, seen: new Set(), retryAt: 0, memoryState: null, storageBroken: false };
      this.channels.set(storageKey, channel);
    }
    return channel;
  }

  /**
   * localStorage is the source of truth, so tabs share one window. The
   * in-memory copy only stands in while storage is failing.
   */
  private readState(channel: Channel): ReportState | null {
    if (channel.storageBroken) return channel.memoryState;
    try {
      const raw = localStorage.getItem(channel.storageKey);
      const parsed = raw ? (JSON.parse(raw) as Partial<ReportState> | null) : null;
      if (parsed && typeof parsed.sentAt === 'number' && typeof parsed.suppressed === 'number') {
        return { sentAt: parsed.sentAt, suppressed: parsed.suppressed };
      }
      return null;
    } catch {
      return channel.memoryState;
    }
  }

  private writeState(channel: Channel, state: ReportState) {
    channel.memoryState = state;
    try {
      localStorage.setItem(channel.storageKey, JSON.stringify(state));
      channel.storageBroken = false;
    } catch {
      // Storage blocked or full: the in-memory copy still limits this page load.
      channel.storageBroken = true;
    }
  }
}

@Injectable()
export class ReportingErrorHandler implements ErrorHandler {
  private reports = inject(ErrorReportService);

  handleError(error: unknown) {
    console.error(error);
    void this.reports.report('angular', error);
  }
}

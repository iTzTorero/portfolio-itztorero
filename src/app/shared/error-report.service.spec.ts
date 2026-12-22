import { TestBed } from '@angular/core/testing';
import {
  ErrorReportService,
  REPORT_STORAGE_KEY,
  REPORT_WINDOW_MS,
  RETRY_COOLDOWN_MS,
  ReportingErrorHandler,
  describeError,
  isNoise,
} from './error-report.service';

const REAL_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('describeError', () => {
  it('keeps name, message and stack of an Error', () => {
    const d = describeError(new TypeError('boom'));
    expect(d.message).toBe('TypeError: boom');
    expect(d.stack).toContain('TypeError');
  });

  it('handles strings, objects and values that cannot be serialized', () => {
    expect(describeError('plain').message).toBe('plain');
    expect(describeError({ code: 7 }).message).toBe('{"code":7}');
    expect(describeError(undefined).message).toBe('undefined');
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    expect(describeError(loop).message).toBe('[object Object]');
  });
});

describe('isNoise', () => {
  it('lets a real error from a real browser through', () => {
    expect(isNoise('TypeError: x is undefined', 'at main.js:1:1', REAL_UA, false)).toBeFalse();
  });

  it('drops bots, automation and missing user agents', () => {
    expect(isNoise('TypeError: x', '', 'Mozilla/5.0 (compatible; Googlebot/2.1)', false)).toBeTrue();
    expect(isNoise('TypeError: x', '', 'Mozilla/5.0 HeadlessChrome/131.0', false)).toBeTrue();
    expect(isNoise('TypeError: x', '', REAL_UA, true)).toBeTrue();
    expect(isNoise('TypeError: x', '', '', false)).toBeTrue();
  });

  it('drops errors that come from browser extensions', () => {
    expect(isNoise('TypeError: x', 'at chrome-extension://abc/content.js:1:1', REAL_UA, false)).toBeTrue();
    expect(isNoise('TypeError: x', 'at moz-extension://abc/content.js:1:1', REAL_UA, false)).toBeTrue();
    expect(isNoise('TypeError: x', 'at webkit-masked-url://hidden/:1:1', REAL_UA, false)).toBeTrue();
  });

  it('drops network failures of our own files, but not of the contact form', () => {
    for (const message of [
      'TypeError: Failed to fetch',
      'TypeError: Load failed',
      'HttpErrorResponse: Http failure response for /assets/i18n/es.json: 0 Unknown Error',
    ]) {
      expect(isNoise(message, '', REAL_UA, false, 'angular')).withContext(message).toBeTrue();
    }
    expect(isNoise('TypeError: Failed to fetch', '', REAL_UA, false, 'contact-form')).toBeFalse();
    // A translation file missing after a deploy is ours to fix.
    expect(
      isNoise('Error: When using the default fallback, a fallback language must be provided in the config!', '', REAL_UA, false, 'angular')
    ).toBeFalse();
  });

  it('drops expected errors', () => {
    for (const message of [
      'Script error.',
      'ResizeObserver loop limit exceeded',
      'ChunkLoadError: Loading chunk 12 failed.',
      'TypeError: Failed to fetch dynamically imported module: https://itztorero.dev/chunk-A.js',
      'AbortError: The user aborted a request.',
    ]) {
      expect(isNoise(message, '', REAL_UA, false)).withContext(message).toBeTrue();
    }
  });
});

describe('ErrorReportService', () => {
  let service: ErrorReportService;
  let fetchSpy: jasmine.Spy;
  let hostSpy: jasmine.Spy;

  const sentBody = (call = 0) => JSON.parse(fetchSpy.calls.argsFor(call)[1].body as string) as Record<string, string>;

  beforeEach(() => {
    localStorage.removeItem(REPORT_STORAGE_KEY);
    localStorage.removeItem(`${REPORT_STORAGE_KEY}:contact-form`);
    spyOnProperty(Navigator.prototype, 'userAgent', 'get').and.returnValue(REAL_UA);
    spyOnProperty(Navigator.prototype, 'webdriver', 'get').and.returnValue(false);
    fetchSpy = spyOn(window, 'fetch').and.callFake(async () => new Response('{"success":true}', { status: 200 }));
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date('2026-12-22T12:00:00Z'));
    service = TestBed.inject(ErrorReportService);
    hostSpy = spyOn(service as unknown as { hostname(): string }, 'hostname').and.returnValue('itztorero.dev');
  });

  afterEach(() => {
    jasmine.clock().uninstall();
    localStorage.removeItem(REPORT_STORAGE_KEY);
    localStorage.removeItem(`${REPORT_STORAGE_KEY}:contact-form`);
  });

  it('sends source, message, stack, version and route', async () => {
    const sent = await service.report('angular', new RangeError('out of range'), 'extra');

    expect(sent).toBeTrue();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = sentBody();
    expect(body['source']).toBe('angular');
    expect(body['message']).toBe('RangeError: out of range');
    expect(body['stack']).toContain('RangeError');
    expect(body['detail']).toBe('extra');
    expect(body['version']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(body['route']).toBe(location.pathname);
    expect(body['subject']).toContain('[itztorero.dev] Error en angular');
    expect(body['suppressed_since_last']).toBe('0');
    expect(body['access_key']).toBeTruthy();
  });

  it('stays quiet outside the live site', async () => {
    hostSpy.and.returnValue('localhost');
    expect(await service.report('angular', new Error('while developing'))).toBeFalse();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('shares the window between tabs: a rollback in one is seen by the other', async () => {
    const otherTab = TestBed.runInInjectionContext(() => new ErrorReportService());
    spyOn(otherTab as unknown as { hostname(): string }, 'hostname').and.returnValue('itztorero.dev');
    let fail!: (reason: unknown) => void;
    fetchSpy.and.returnValue(new Promise((_, reject) => (fail = reject)));

    const pending = service.report('angular', new Error('first'));
    expect(await otherTab.report('angular', new Error('second'))).toBeFalse();
    fail(new TypeError('Failed to fetch'));
    expect(await pending).toBeFalse();

    fetchSpy.and.callFake(async () => new Response('{"success":true}', { status: 200 }));
    expect(await otherTab.report('angular', new Error('third'))).toBeTrue();
    expect(sentBody(1)['suppressed_since_last']).toBe('1');
  });

  it('does not send noise', async () => {
    expect(await service.report('angular', new Error('ResizeObserver loop limit exceeded'))).toBeFalse();
    expect(await service.report('window.onerror', 'Script error.')).toBeFalse();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(localStorage.getItem(REPORT_STORAGE_KEY)).toBeNull();
  });

  it('sends at most one report per window and counts the suppressed ones', async () => {
    expect(await service.report('angular', new Error('first'))).toBeTrue();
    expect(await service.report('angular', new Error('second'))).toBeFalse();
    expect(await service.report('angular', new Error('third'))).toBeFalse();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    jasmine.clock().tick(REPORT_WINDOW_MS + 1);
    expect(await service.report('angular', new Error('fourth'))).toBeTrue();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(sentBody(1)['suppressed_since_last']).toBe('2');
  });

  it('counts a repeated error once per window and reports it again in the next one', async () => {
    expect(await service.report('angular', new Error('first'))).toBeTrue();
    for (let i = 0; i < 5; i++) {
      expect(await service.report('angular', new Error('looping'))).toBeFalse();
    }
    expect(JSON.parse(localStorage.getItem(REPORT_STORAGE_KEY)!).suppressed).toBe(1);

    jasmine.clock().tick(REPORT_WINDOW_MS + 1);
    expect(await service.report('angular', new Error('looping'))).toBeTrue();
    expect(sentBody(1)['suppressed_since_last']).toBe('1');
  });

  it('keeps the limit across page loads through localStorage', async () => {
    localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify({ sentAt: Date.now() - 1000, suppressed: 4 }));

    expect(await service.report('angular', new Error('after reload'))).toBeFalse();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(REPORT_STORAGE_KEY)!).suppressed).toBe(5);
  });

  it('ignores a corrupt or future-dated stored state', async () => {
    localStorage.setItem(REPORT_STORAGE_KEY, 'not json');
    expect(await service.report('angular', new Error('one'))).toBeTrue();

    localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify({ sentAt: Date.now() + 10 * REPORT_WINDOW_MS, suppressed: 0 }));
    jasmine.clock().tick(REPORT_WINDOW_MS + 1);
    localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify({ sentAt: Date.now() + 10 * REPORT_WINDOW_MS, suppressed: 0 }));
    expect(await service.report('angular', new Error('two'))).toBeTrue();
  });

  it('gives the contact form its own window, so another error cannot hide a failed lead', async () => {
    expect(await service.report('angular', new Error('unrelated'))).toBeTrue();
    expect(await service.report('contact-form', new TypeError('Failed to fetch'))).toBeTrue();
    expect(await service.report('contact-form', new Error('Web3Forms rejected the message (HTTP 400)'))).toBeFalse();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(sentBody(1)['source']).toBe('contact-form');
  });

  it('still limits when localStorage can be read but not written', async () => {
    localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify({ sentAt: Date.now() - 2 * REPORT_WINDOW_MS, suppressed: 0 }));
    spyOn(Storage.prototype, 'setItem').and.throwError('quota');

    expect(await service.report('angular', new Error('first'))).toBeTrue();
    expect(await service.report('angular', new Error('second'))).toBeFalse();
    expect(await service.report('angular', new Error('third'))).toBeFalse();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('still limits when localStorage is blocked', async () => {
    spyOn(Storage.prototype, 'getItem').and.throwError('blocked');
    spyOn(Storage.prototype, 'setItem').and.throwError('blocked');

    expect(await service.report('angular', new Error('first'))).toBeTrue();
    expect(await service.report('angular', new Error('second'))).toBeFalse();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('truncates long messages and stacks', async () => {
    const error = new Error('m'.repeat(5000));
    error.stack = 's'.repeat(20000);
    await service.report('angular', error);

    expect(sentBody()['message'].length).toBe(500);
    expect(sentBody()['stack'].length).toBe(4000);
  });

  it('never throws when the request fails, and gives the window back after a cooldown', async () => {
    localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify({ sentAt: Date.now() - 2 * REPORT_WINDOW_MS, suppressed: 3 }));
    fetchSpy.and.rejectWith(new TypeError('Failed to fetch'));
    expect(await service.report('angular', new Error('offline'))).toBeFalse();
    expect(JSON.parse(localStorage.getItem(REPORT_STORAGE_KEY)!).suppressed).toBe(3);

    // Within the cooldown nothing is attempted, so a dead endpoint is not hammered.
    expect(await service.report('angular', new Error('right after'))).toBeFalse();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    jasmine.clock().tick(RETRY_COOLDOWN_MS + 1);
    fetchSpy.and.callFake(async () => new Response('{"success":true}', { status: 200 }));
    expect(await service.report('angular', new Error('offline'))).toBeTrue();
    expect(sentBody(2 - 1)['suppressed_since_last']).toBe('3');
  });

  it('treats an HTTP error or a 200 with success:false as not sent', async () => {
    fetchSpy.and.callFake(async () => new Response('{"success":false}', { status: 429 }));
    expect(await service.report('angular', new Error('quota'))).toBeFalse();

    jasmine.clock().tick(RETRY_COOLDOWN_MS + 1);
    fetchSpy.and.callFake(async () => new Response('{"success":false}', { status: 200 }));
    expect(await service.report('angular', new Error('soft reject'))).toBeFalse();
    expect(JSON.parse(localStorage.getItem(REPORT_STORAGE_KEY)!).sentAt).toBe(0);
  });

  it('reports errors thrown outside Angular through the window listeners', () => {
    const reportSpy = spyOn(service, 'report').and.resolveTo(true);
    const listeners = new Map<string, (event: unknown) => void>();
    const addSpy = spyOn(window, 'addEventListener').and.callFake(((type: string, listener: (event: unknown) => void) => {
      listeners.set(type, listener);
    }) as typeof window.addEventListener);

    service.init();
    service.init();
    expect(addSpy).toHaveBeenCalledTimes(2);

    const error = new Error('outside zone');
    listeners.get('error')!({ error, message: error.message, filename: 'main.js', lineno: 3, colno: 9 });
    // A failed <img> or <script> load fires 'error' with nothing to report.
    listeners.get('error')!({ message: '', error: null });
    listeners.get('unhandledrejection')!({ reason: 'rejected' });

    expect(reportSpy).toHaveBeenCalledTimes(2);
    expect(reportSpy).toHaveBeenCalledWith('window.onerror', error, 'main.js:3:9');
    expect(reportSpy).toHaveBeenCalledWith('unhandledrejection', 'rejected');
  });
});

describe('ReportingErrorHandler', () => {
  it('logs the error and reports it', () => {
    const reports = jasmine.createSpyObj<ErrorReportService>('ErrorReportService', ['report']);
    reports.report.and.resolveTo(true);
    TestBed.configureTestingModule({
      providers: [ReportingErrorHandler, { provide: ErrorReportService, useValue: reports }],
    });
    const consoleSpy = spyOn(console, 'error');
    const error = new Error('in a component');

    TestBed.inject(ReportingErrorHandler).handleError(error);

    expect(consoleSpy).toHaveBeenCalledWith(error);
    expect(reports.report).toHaveBeenCalledWith('angular', error);
  });
});

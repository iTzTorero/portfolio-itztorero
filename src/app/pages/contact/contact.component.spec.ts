import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@ngneat/transloco';
import { ContactPage } from './contact.component';
import { ErrorReportService } from '../../shared/error-report.service';
import { SeoService } from '../../shared/seo.service';

describe('ContactPage', () => {
  let fixture: ComponentFixture<ContactPage>;
  let page: ContactPage;
  let fetchSpy: jasmine.Spy;
  let reports: jasmine.SpyObj<ErrorReportService>;

  const fill = () =>
    page.form.setValue({ name: 'Ana Prueba', email: 'ana@example.com', message: 'Hola, este es un mensaje de prueba.' });

  beforeEach(async () => {
    reports = jasmine.createSpyObj<ErrorReportService>('ErrorReportService', ['report']);
    reports.report.and.resolveTo(true);
    fetchSpy = spyOn(window, 'fetch');

    await TestBed.configureTestingModule({
      imports: [
        ContactPage,
        TranslocoTestingModule.forRoot({
          langs: {
            en: { contact: { error: 'Something went wrong.', mail: { subject: 'Contact from {{name}}', body: '{{name}} {{email}} {{message}}' } } },
          },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
          preloadLangs: true,
        }),
      ],
      providers: [
        { provide: ErrorReportService, useValue: reports },
        { provide: SeoService, useValue: { update: () => undefined } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ContactPage);
    page = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('does not send an invalid form', async () => {
    await page.submit();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(page.status()).toBe('idle');
  });

  it('marks the message as sent and reports nothing when Web3Forms accepts it', async () => {
    fetchSpy.and.resolveTo(new Response('{"success":true,"message":"Email sent"}', { status: 200 }));
    fill();
    await page.submit();

    expect(page.status()).toBe('sent');
    const body = JSON.parse(fetchSpy.calls.argsFor(0)[1].body as string) as Record<string, string>;
    expect(body['subject']).toBe('Contact from Ana Prueba');
    expect(reports.report).not.toHaveBeenCalled();
  });

  it('reports a rejection with the HTTP status and the provider reason, without the visitor text', async () => {
    fetchSpy.and.resolveTo(new Response('{"success":false,"message":"Invalid access key"}', { status: 400 }));
    fill();
    await page.submit();

    expect(page.status()).toBe('error');
    expect(reports.report).toHaveBeenCalledTimes(1);
    const [source, error, detail] = reports.report.calls.argsFor(0);
    expect(source).toBe('contact-form');
    expect((error as Error).message).toContain('HTTP 400');
    expect(detail).toBe('Invalid access key');
    expect(JSON.stringify([String(error), detail])).not.toContain('ana@example.com');
  });

  it('treats a 200 that says success:false as a failure', async () => {
    fetchSpy.and.resolveTo(new Response('{"success":false,"message":"Spam detected"}', { status: 200 }));
    fill();
    await page.submit();

    expect(page.status()).toBe('error');
    expect(reports.report).toHaveBeenCalledTimes(1);
  });

  it('reports a network failure and keeps what the visitor wrote', async () => {
    const failure = new TypeError('Failed to fetch');
    fetchSpy.and.rejectWith(failure);
    fill();
    await page.submit();

    expect(page.status()).toBe('error');
    expect(reports.report).toHaveBeenCalledWith('contact-form', failure, '');
    expect(page.form.value.message).toBe('Hola, este es un mensaje de prueba.');
  });

  it('offers a prefilled mailto link next to the error', async () => {
    fetchSpy.and.resolveTo(new Response('nope', { status: 500 }));
    fill();
    await page.submit();
    fixture.detectChanges();

    const link = (fixture.nativeElement as HTMLElement).querySelector<HTMLAnchorElement>('p.error a');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toContain('mailto:');
    expect(decodeURIComponent(link!.getAttribute('href')!)).toContain('Hola, este es un mensaje de prueba.');
  });

  it('shows the error with a plain mailto when the message cannot be encoded', async () => {
    fetchSpy.and.resolveTo(new Response('nope', { status: 500 }));
    page.form.setValue({ name: 'Ana Prueba', email: 'ana@example.com', message: 'Medio emoji \uD83D suelto' });
    await page.submit();

    expect(page.status()).toBe('error');
    expect(page.mailtoHref).toBe(`mailto:${page.contactEmail}`);
    expect(reports.report).toHaveBeenCalledTimes(1);
  });

  it('builds the mailto from what is in the form now, not from the failed attempt', async () => {
    fetchSpy.and.resolveTo(new Response('nope', { status: 500 }));
    fill();
    await page.submit();
    page.form.controls.message.setValue('Texto corregido tras el fallo.');

    expect(decodeURIComponent(page.mailtoHref)).toContain('Texto corregido tras el fallo.');
    expect(decodeURIComponent(page.mailtoHref)).not.toContain('mensaje de prueba');
  });

  it('leaves the body out of the mailto when it would be too long for a link', () => {
    page.form.setValue({ name: 'Ana Prueba', email: 'ana@example.com', message: 'ñ'.repeat(1000) });

    expect(page.mailtoHref.length).toBeLessThan(1800);
    expect(decodeURIComponent(page.mailtoHref)).toBe(`mailto:${page.contactEmail}?subject=Contact from Ana Prueba`);
  });

  it('trusts a 2xx whose body cannot be read: the message was delivered', async () => {
    const res = new Response('{"success":true}', { status: 200 });
    spyOn(res, 'text').and.rejectWith(new TypeError('network error'));
    fetchSpy.and.resolveTo(res);
    fill();
    await page.submit();

    expect(page.status()).toBe('sent');
    expect(reports.report).not.toHaveBeenCalled();
  });
});

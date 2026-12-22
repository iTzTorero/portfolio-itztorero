import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, Validators, ReactiveFormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@ngneat/transloco';
import { SeoService } from '../../shared/seo.service';
import { AnalyticsService } from '../../shared/analytics.service';
import { CONTACT_FORM_SOURCE, ErrorReportService } from '../../shared/error-report.service';
import { WEB3FORMS_ACCESS_KEY, WEB3FORMS_ENDPOINT } from '../../shared/web3forms';

const CONTACT_EMAIL = 'valenzuelacastrojuanpablo@gmail.com';
/** Longer mailto: links are cut or ignored by some browsers and mail clients. */
const MAX_MAILTO_LENGTH = 1800;

type SubmitStatus = 'idle' | 'sending' | 'sent' | 'mailto' | 'error';

@Component({
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TranslocoPipe],
  templateUrl: './contact.component.html',
  styleUrl: './contact.component.scss',
})
export class ContactPage {
  readonly contactEmail = CONTACT_EMAIL;

  private analytics = inject(AnalyticsService);
  private errors = inject(ErrorReportService);

  /**
   * Shown next to the error message so a failed send still has a way out.
   * Built from what is in the form right now, so edits after the failure count.
   */
  get mailtoHref(): string {
    const plain = `mailto:${CONTACT_EMAIL}`;
    try {
      const { name, email, message } = this.form.value;
      const full = this.buildMailto(name ?? '', email ?? '', message ?? '');
      if (full.length <= MAX_MAILTO_LENGTH) return full;
      // Too long to travel in a link: open the draft and let the visitor paste.
      const subject = encodeURIComponent(this.transloco.translate('contact.mail.subject', { name: name ?? '' }));
      return `${plain}?subject=${subject}`;
    } catch {
      // encodeURIComponent throws on a lone surrogate (half an emoji).
      return plain;
    }
  }

  status = signal<SubmitStatus>('idle');

  get whatsappLink(): string {
    const text = this.transloco.translate('contact.whatsappText');
    return `https://wa.me/526871748530?text=${encodeURIComponent(text)}`;
  }

  trackWhatsApp() {
    this.analytics.track('contact_click', { channel: 'whatsapp' });
  }

  form = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    email: ['', [Validators.required, Validators.email]],
    message: ['', [Validators.required, Validators.minLength(10)]],
  });

  constructor(private fb: FormBuilder, private transloco: TranslocoService, seo: SeoService) {
    const es = this.transloco.getActiveLang() === 'es';
    seo.update({
      title: es ? 'Contacto — Vacantes y proyectos' : 'Contact — Roles & Projects',
      description: es
        ? '¿Una vacante de backend, cloud o IA, o un sistema para tu negocio? Escríbele a Juan Pablo Valenzuela desde esta página; responde en menos de 24 horas.'
        : 'Hiring for a backend, cloud or AI role — or need software built for your business? Message Juan Pablo Valenzuela directly from this page.',
      path: '/contact',
    });
  }

  async submit() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const name = this.form.value.name ?? '';
    const email = this.form.value.email ?? '';
    const message = this.form.value.message ?? '';

    if (WEB3FORMS_ACCESS_KEY) {
      await this.sendViaWeb3Forms(name, email, message);
      return;
    }

    this.sendViaMailto(name, email, message);
  }

  private async sendViaWeb3Forms(name: string, email: string, message: string) {
    this.status.set('sending');
    try {
      const res = await fetch(WEB3FORMS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          access_key: WEB3FORMS_ACCESS_KEY,
          subject: this.transloco.translate('contact.mail.subject', { name }),
          from_name: name,
          name,
          email,
          message,
        }),
      });

      // Web3Forms answers JSON with `success`; a 200 that says false is a failure too.
      let accepted = res.ok;
      // Only the provider's own explanation goes into the report, never an echo of the form.
      let reason = '';
      try {
        const body = JSON.parse(await res.text()) as { success?: unknown; message?: unknown };
        if (body.success === false) accepted = false;
        if (typeof body.message === 'string') reason = body.message;
      } catch {
        // Body unreadable or not JSON: trust the HTTP status.
      }

      if (accepted) {
        this.status.set('sent');
        this.analytics.track('contact_submit', { method: 'web3forms' });
        this.form.reset();
      } else {
        this.fail(new Error(`Web3Forms rejected the message (HTTP ${res.status})`), reason);
      }
    } catch (error) {
      this.fail(error, '');
    }
  }

  /** The visitor gets a prefilled mailto: and the owner gets an error report. */
  private fail(error: unknown, response: string) {
    this.status.set('error');
    // The visitor's own text stays out of the report: only what failed.
    void this.errors.report(CONTACT_FORM_SOURCE, error, response);
  }

  private buildMailto(name: string, email: string, message: string): string {
    // Transloco fills the {{placeholders}} itself; without params it blanks them.
    const subject = encodeURIComponent(this.transloco.translate('contact.mail.subject', { name }));
    const body = encodeURIComponent(this.transloco.translate('contact.mail.body', { name, email, message }));

    return `mailto:${CONTACT_EMAIL}?subject=${subject}&body=${body}`;
  }

  private sendViaMailto(name: string, email: string, message: string) {
    window.location.href = this.buildMailto(name, email, message);

    this.analytics.track('contact_click', { channel: 'mailto' });
    this.status.set('mailto');
    this.form.reset();
  }
}

import { CommonModule } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@ngneat/transloco';
import { toSignal } from '@angular/core/rxjs-interop';
import { SeoService } from '../../shared/seo.service';
import { LangService } from '../../shared/lang.service';
import { AnalyticsService } from '../../shared/analytics.service';

@Component({
  standalone: true,
  imports: [RouterLink, CommonModule, TranslocoPipe],
  templateUrl: './home.component.html',
  styleUrl: './home.component.scss',
})
export class HomePage {
  name = 'Juan Pablo Valenzuela Castro';
  location = 'Mexico (Remote)';
  email = 'valenzuelacastrojuanpablo@gmail.com';

  lang = inject(LangService);
  analytics = inject(AnalyticsService);

  skillGroups = [
    { label: 'home.skills.backendCloud', items: ['Node.js', 'Python (FastAPI)', 'PostgreSQL', 'Redis', 'GCP', 'Firebase', 'DigitalOcean', 'Docker', 'GitHub Actions'] },
    { label: 'home.skills.ai', items: ['Claude Code agent workflows', 'MCP servers', 'GPT agents (function calling)', 'ML Pipelines', 'Computer Vision'] },
    { label: 'home.skills.product', items: ['Stripe (subscriptions, webhooks)', 'CFDI 4.0 e-invoicing', 'WhatsApp Cloud API', 'Multi-tenant SaaS'] },
    { label: 'home.skills.frontend', items: ['Angular (signals, PWA)', 'Vue 3 / Nuxt', 'TypeScript', 'Tailwind', 'Playwright'] },
  ];

  private langSignal = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

  cvUrl = computed(() =>
    this.langSignal() === 'es'
      ? 'assets/CV_JuanPablo_Valenzuela_ES.pdf'
      : 'assets/CV_JuanPablo_Valenzuela_EN.pdf'
  );

  cvFilename = computed(() =>
    this.langSignal() === 'es'
      ? 'CV_JuanPablo_Valenzuela_ES.pdf'
      : 'CV_JuanPablo_Valenzuela_EN.pdf'
  );

  constructor(private transloco: TranslocoService, seo: SeoService) {
    const es = this.lang.lang === 'es';
    seo.update({
      title: es
        ? 'Juan Pablo Valenzuela — Senior Software Engineer · Backend, Cloud e IA'
        : 'Juan Pablo Valenzuela — Senior Software Engineer · Backend, Cloud & AI',
      titleAbsolute: true,
      description: es
        ? 'Ingeniero de software senior: líder técnico de un ERP con 1.27M+ transacciones y SaaS en producción con agentes LLM, Stripe y CFDI 4.0. Abierto a roles remotos.'
        : 'Senior software engineer: tech lead of an ERP processing 1.27M+ transactions, plus production SaaS with LLM agents, Stripe and CFDI 4.0. Open to remote roles.',
      path: '/',
    });
  }

  trackCvDownload() {
    this.analytics.track('cv_download', { lang: this.lang.lang });
  }

  trackContactClick(channel: string) {
    this.analytics.track('contact_click', { channel });
  }
}

# CLAUDE.md — Portafolio personal (itztorero.dev)

Sitio de portafolio profesional de Juan Pablo. Es la identidad personal, distinta de VALC Tech
(`valc/web`). En producción en https://itztorero.dev.

## Stack
- Angular 17 con SSR/prerender (`main.server.ts`), SCSS, i18n con Transloco (`transloco.loader.ts`).
- Rutas a prerenderizar y `sitemap.xml` generados por `scripts/gen-prerender.mjs` (corre en `prebuild`).
- CVs en `scripts/cv/`.
- Firebase Hosting en el proyecto `portfolio-itztorero`. Sin CI.

## Comandos
- `npm start`: dev server.
- `npm run build`: genera rutas y compila.
- Deploy (solo con el sí de JP): `npm run build && npm run deploy`.
  **Ojo:** `deploy.sh` hace `git add -A` y commit automático; no usarlo, porque se salta el `git add` selectivo.

## Reglas
- Menciona trabajos de ASL y CRM Services solo como portafolio; ese trabajo está fuera del alcance del orquestador.
- Angular 17 está por debajo de la convención (v18+); migrar solo si JP lo pide.
- Reglas generales en `../_orquestador/REGLAS.md`.

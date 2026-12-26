// Blog: posts em content/posts/*.md (editados pela cliente no Pages CMS, ver .pages.yml) viram páginas em /blog/.
// As imagens enviadas pelo painel ficam em src/assets/uploads e saem otimizadas (WebP em 3 larguras) em dist/assets/uploads.
import { readFile, readdir, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, extname, basename } from 'node:path';
import { Marked } from 'marked';
import { parse as parseYaml } from 'yaml';
import sharp from 'sharp';

// Texto vindo do painel: escapado e sem "{{", para não virar token do build.mjs.
export const noTok = (s) => String(s).replaceAll('{{', '{&#123;');
export const esc = (s) => noTok(String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]));
const slugify = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const dataBR = (d) => `${d.getUTCDate()} de ${MESES[d.getUTCMonth()]} de ${d.getUTCFullYear()}`;
const iso = (d) => d.toISOString().slice(0, 10);

// ---------- Imagens enviadas pelo painel ----------
const WIDTHS = [480, 960, 1600];
export async function processUploads(srcDir, outDir) {
  const map = new Map(); // '/assets/uploads/foto.jpg' -> { src, srcset, width, height }
  if (!existsSync(srcDir)) return map;
  await mkdir(outDir, { recursive: true });
  for (const file of await readdir(srcDir)) {
    const ext = extname(file).toLowerCase();
    const input = join(srcDir, file);
    if (!['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'].includes(ext)) {
      if (!file.startsWith('.')) await copyFile(input, join(outDir, file)); // PDFs e outros anexos vão como estão
      continue;
    }
    const buf = await readFile(input);
    const hash = createHash('sha1').update(buf).digest('hex').slice(0, 8);
    const base = slugify(basename(file, ext)) || 'imagem';
    const img = sharp(buf, { failOn: 'none' }).rotate(); // .rotate() aplica a orientação EXIF das fotos de celular
    const { width = 1600, height = 1200 } = await img.metadata();
    const widths = WIDTHS.filter((w) => w < width).concat(Math.min(width, WIDTHS.at(-1))).filter((w, i, a) => a.indexOf(w) === i);
    const set = [];
    for (const w of widths) {
      const name = `${base}-${w}.webp`;
      await img.clone().resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toFile(join(outDir, name));
      set.push([`/assets/uploads/${name}?v=${hash}`, w]);
    }
    const mid = set.find(([, w]) => w >= 960) || set.at(-1);
    map.set(`/assets/uploads/${file}`, { src: mid[0], srcset: set.map(([u, w]) => `${u} ${w}w`).join(', '), width: mid[1], height: Math.round(height * mid[1] / width) });
  }
  return map;
}

const imgTag = (map, href, alt, { sizes = '(min-width: 48rem) 46rem, 92vw', eager = false, cls = '' } = {}) => {
  const im = map.get(href);
  const common = `alt="${esc(alt)}"${cls ? ` class="${cls}"` : ''}${eager ? ' fetchpriority="high"' : ' loading="lazy" decoding="async"'}`;
  if (!im) return /^\/[\w/.-]+$/.test(href) ? `<img src="${esc(href)}" ${common}>` : '';
  return `<img src="${im.src}" srcset="${im.srcset}" sizes="${sizes}" width="${im.width}" height="${im.height}" ${common}>`;
};

// ---------- Markdown ----------
// HTML cru no texto vira texto (nada de script ou iframe vindo do painel); links só http(s), mailto, tel e internos.
const safeHref = (h) => /^(https?:|mailto:|tel:|\/|#)/i.test(h || '') ? h : null;
function markdown(map) {
  const md = new Marked({ gfm: true, breaks: true });
  md.use({
    walkTokens(t) { if (t.type === 'heading') t.depth = Math.min(Math.max(t.depth, 2), 4); }, // o título do post é o único h1
    renderer: {
      html({ text }) { return esc(text); },
      link({ href, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const h = safeHref(href);
        if (!h) return inner;
        const ext = /^https?:/i.test(h) && !/^https?:\/\/(www\.)?ksadvocaciaempresarial\.com\.br/i.test(h);
        return `<a href="${esc(h)}"${ext ? ' target="_blank" rel="noopener noreferrer"' : ''}>${inner}</a>`;
      },
      image({ href, text }) { return imgTag(map, href, text); },
    },
  });
  return (s) => noTok(md.parse(s || ''));
}

// ---------- Posts ----------
export async function loadPosts(dir) {
  if (!existsSync(dir)) return [];
  const posts = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.md') && !f.startsWith('.'))) {
    const raw = (await readFile(join(dir, file), 'utf8')).replace(/^﻿/, '');
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    const data = m ? parseYaml(m[1]) || {} : {};
    const body = m ? m[2] : raw;
    if (data.draft === true || !data.title) continue; // rascunho ou sem título: não publica
    const date = new Date(data.date instanceof Date ? data.date : `${String(data.date || '').slice(0, 10)}T12:00:00Z`);
    if (Number.isNaN(+date)) throw new Error(`${file}: data inválida (${data.date})`);
    const slug = slugify(basename(file, '.md')) || slugify(data.title);
    posts.push({ file, slug, title: String(data.title).trim(), description: String(data.description || '').trim(), cover: data.cover || '', coverAlt: data.cover_alt || '', date, body });
  }
  const seen = new Set();
  for (const p of posts) { if (seen.has(p.slug)) throw new Error(`dois posts com o mesmo endereço: ${p.slug}`); seen.add(p.slug); }
  return posts.sort((a, b) => b.date - a.date || a.title.localeCompare(b.title));
}

// ---------- Páginas ----------
export function blogPages(posts, map, { SITE_URL, author, firmName }) {
  const render = markdown(map);
  const pages = [];
  const crumbs = (items) => `<nav class="crumbs" aria-label="Você está em"><ol role="list">${items.map(([t, h]) => h ? `<li><a href="${h}">${esc(t)}</a></li>` : `<li aria-current="page">${esc(t)}</li>`).join('')}</ol></nav>`;

  const cards = posts.map((p) => `
      <li class="post-card" data-reveal>
        <a class="post-card__link" href="/blog/${p.slug}/">
          ${p.cover ? `<span class="post-card__media">${imgTag(map, p.cover, p.coverAlt || '', { sizes: '(min-width: 64rem) 30rem, (min-width: 48rem) 45vw, 92vw' })}</span>` : ''}
          <span class="post-card__body">
            <time class="post-card__date" datetime="${iso(p.date)}">${dataBR(p.date)}</time>
            <span class="post-card__t">${esc(p.title)}</span>
            ${p.description ? `<span class="post-card__d">${esc(p.description)}</span>` : ''}
            <span class="post-card__more" aria-hidden="true">Ler artigo <svg class="icon"><use href="#i-arrow"/></svg></span>
          </span>
        </a>
      </li>`).join('');
  pages.push({
    meta: { path: '/blog/', title: `Blog | ${firmName}\u0020em\u0020Ponta\u0020Grossa,\u0020PR`, description: `Artigos\u0020práticos\u0020para\u0020empresários\u0020sobre\u0020contratos,\u0020equipe,\u0020cobrança\u0020e\u0020decisões\u0020da\u0020empresa,\u0020por\u0020Dra.\u0020Karolem\u0020Silva,\u0020em\u0020Ponta\u0020Grossa,\u0020PR.`, noindex: posts.length === 0 },
    body: `
<section class="page-hero page-hero--compact">
  <div class="wrap">
    ${crumbs([['Início', '/'], ['Blog']])}
    <h1 class="h1" data-split>Blog&nbsp;para&nbsp;empresários</h1>
    <p class="lead" data-reveal>Artigos e orientações para empresas, escritos por ${esc(author)}.</p>
  </div>
</section>
<section class="section section--light">
  <div class="wrap">
    ${posts.length ? `<ul class="posts" role="list">${cards}\n    </ul>` : '<p class="posts-empty">Os primeiros artigos chegam em breve.</p>'}
  </div>
</section>`,
  });

  for (const p of posts) {
    const url = SITE_URL && `${SITE_URL}/blog/${p.slug}/`;
    const cover = p.cover && map.get(p.cover);
    const ld = {
      '@context': 'https://schema.org', '@type': 'BlogPosting', headline: p.title, description: p.description, datePublished: iso(p.date),
      author: { '@type': 'Person', name: author }, publisher: { '@type': 'Organization', name: firmName },
      ...(url && { mainEntityOfPage: url, url }), ...(SITE_URL && cover && { image: SITE_URL + cover.src.split('?')[0] }),
    };
    pages.push({
      meta: { path: `/blog/${p.slug}/`, title: `${p.title} | ${firmName}`, description: p.description || p.title, ogType: 'article', ogImage: cover ? cover.src.split('?')[0] : null, lastmod: iso(p.date), ld },
      body: `
<article>
  <header class="page-hero page-hero--compact">
    <div class="wrap">
      ${crumbs([['Início', '/'], ['Blog', '/blog/'], [p.title]])}
      <h1 class="h1 post-title">${esc(p.title)}</h1>
      <p class="post-meta"><time datetime="${iso(p.date)}">${dataBR(p.date)}</time> · ${esc(author)}</p>
    </div>
  </header>
  <div class="section section--light post-section">
    <div class="wrap prose">
      ${p.cover ? `<figure class="post-cover">${imgTag(map, p.cover, p.coverAlt || '', { eager: true })}</figure>` : ''}
      ${render(p.body)}
      <aside class="post-cta">
        <p class="post-cta__t">Quer conversar sobre o caso da sua empresa?</p>
        <a class="btn btn--gold" href="{{wa:Olá, li o artigo “${p.title.replace(/[{}]/g, '')}” no site e gostaria de conversar.}}" target="_blank" rel="noopener"><svg class="icon" aria-hidden="true"><use href="#i-whatsapp"/></svg>Conversar no WhatsApp</a>
      </aside>
      <p><a class="link" href="/blog/">Ver todos os artigos <svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg></a></p>
    </div>
  </div>
</article>`,
    });
  }
  return pages;
}

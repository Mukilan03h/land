import { CONTACT } from './config.js';

/* ------------------------------------------------------------ cover video */
const video = document.querySelector('.cover video');
const playBtn = document.querySelector('[data-act="play"]');
if (video) {
  const sync = () => playBtn?.setAttribute('aria-pressed', String(!video.paused));
  video.addEventListener('play', sync);
  video.addEventListener('pause', sync);
  playBtn?.addEventListener('click', () => (video.paused ? video.play() : video.pause()));
  // some browsers block autoplay until interaction; retry quietly
  video.play().catch(() => addEventListener('pointerdown', () => video.play(), { once: true }));
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) video.pause();
}
document.querySelector('[data-act="tour"]')?.addEventListener('click', () => {
  openLightbox([{ type: 'video', src: 'assets/video/site-tour.mp4', poster: 'assets/video/site-tour-poster.jpg', caption: 'Site walkthrough · Aadhithya Elite Farm House' }], 0);
});

/* ------------------------------------------------------------ portfolio */
const ITEMS = [
  { cat: 'renders', src: 'assets/img/renders/render-villa-pool.jpg', caption: 'Private pool villa: your own amenities on a 5,000 sq.ft estate', span: 'wide tall' },
  { cat: 'site', src: 'assets/img/site/site-01.jpg', caption: 'Internal road with avenue planting' },
  { cat: 'renders', src: 'assets/img/renders/render-entrance.jpg', caption: 'Signature entrance' },
  { cat: 'site', src: 'assets/img/site/site-07.jpg', caption: 'Plots ready, viewed from the elevation', span: 'wide' },
  { cat: 'renders', src: 'assets/img/renders/render-gate.jpg', caption: 'Gated community entrance, DTCP (HNTDA) approved', span: 'wide' },
  { cat: 'site', src: 'assets/img/site/site-02.jpg', caption: 'Plot frontage on the main road' },
  { cat: 'site', src: 'assets/img/site/site-04.jpg', caption: 'Levelled plot with compound wall' },
  { cat: 'renders', src: 'assets/img/renders/render-villa.jpg', caption: 'Contemporary home concept' },
  { cat: 'site', src: 'assets/img/site/site-03.jpg', caption: 'Palm-lined 9.80 m roads' },
  { cat: 'renders', src: 'assets/img/renders/render-nature.jpg', caption: '1000 trees, surrounded by nature', span: 'tall' },
  { cat: 'site', src: 'assets/img/site/site-06.jpg', caption: 'Avenue towards the rear compound', span: 'wide' },
  { cat: 'site', src: 'assets/img/site/site-05.jpg', caption: 'Mature trees along the boundary' },
  { cat: 'site', src: 'assets/img/site/site-08.jpg', caption: 'Corner plot by the tree belt' },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
    cat: 'brochure', src: `assets/img/brochure/page-${n}.jpg`, caption: `Brochure: page ${n} of 8`, span: n === 4 ? 'wide' : '',
  })),
];
const grid = document.querySelector('.portfolio-grid');
let current = 'all';
function renderGrid() {
  const list = ITEMS.filter((it) => current === 'all' ? it.cat !== 'brochure' : it.cat === current);
  grid.dataset.cat = current;
  grid.innerHTML = '';
  list.forEach((it, i) => {
    const fig = document.createElement('figure');
    fig.className = `tile ${current === 'brochure' ? '' : it.span || ''}`;
    fig.style.setProperty('--i', i);
    fig.innerHTML = `
      <button type="button" aria-label="Open image: ${it.caption}">
        <img src="${it.src}" alt="${it.caption}" loading="lazy" decoding="async">
      </button>
      <figcaption><span class="tag">${{ site: 'Site photo', renders: 'Visualisation', brochure: 'Brochure' }[it.cat]}</span>${it.caption}</figcaption>`;
    fig.querySelector('button').addEventListener('click', () => openLightbox(list, i));
    grid.appendChild(fig);
  });
}
document.querySelectorAll('.tabs [data-cat]').forEach((b) =>
  b.addEventListener('click', () => {
    current = b.dataset.cat;
    document.querySelectorAll('.tabs [data-cat]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    renderGrid();
  }),
);
renderGrid();

/* ------------------------------------------------------------ lightbox */
const lb = document.querySelector('.lightbox');
const lbMedia = lb.querySelector('.lb-media');
const lbCap = lb.querySelector('.lb-caption');
let lbList = [], lbIdx = 0, lastFocus = null;
function showLb() {
  const it = lbList[lbIdx];
  lbMedia.innerHTML = it.type === 'video'
    ? `<video src="${it.src}" poster="${it.poster}" controls autoplay playsinline></video>`
    : `<img src="${it.src}" alt="${it.caption}">`;
  lbCap.textContent = `${it.caption}${lbList.length > 1 ? `  ·  ${lbIdx + 1} / ${lbList.length}` : ''}`;
  lb.classList.toggle('single', lbList.length < 2);
}
function openLightbox(list, i) {
  lbList = list; lbIdx = i; lastFocus = document.activeElement;
  showLb();
  lb.hidden = false;
  requestAnimationFrame(() => lb.classList.add('open'));
  document.body.style.overflow = 'hidden';
  lb.querySelector('[data-lb="close"]').focus();
  video?.pause();
}
function closeLightbox() {
  lb.classList.remove('open');
  document.body.style.overflow = '';
  setTimeout(() => { lb.hidden = true; lbMedia.innerHTML = ''; }, 250);
  lastFocus?.focus();
  video?.play().catch(() => {});
}
const step = (d) => { lbIdx = (lbIdx + d + lbList.length) % lbList.length; showLb(); };
lb.querySelector('[data-lb="close"]').addEventListener('click', closeLightbox);
lb.querySelector('[data-lb="prev"]').addEventListener('click', () => step(-1));
lb.querySelector('[data-lb="next"]').addEventListener('click', () => step(1));
lb.addEventListener('click', (e) => { if (e.target === lb) closeLightbox(); });
addEventListener('keydown', (e) => {
  if (lb.hidden) return;
  if (e.key === 'Escape') closeLightbox();
  if (e.key === 'ArrowRight') step(1);
  if (e.key === 'ArrowLeft') step(-1);
});
let touchX = null;
lb.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
lb.addEventListener('touchend', (e) => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
  touchX = null;
});

/* ------------------------------------------------------------ contact */
const telHref = (p) => `tel:${p.replace(/[^\d+]/g, '')}`;
const rows = [
  CONTACT.phone && { k: 'Call', v: CONTACT.phone, href: telHref(CONTACT.phone) },
  CONTACT.whatsapp && { k: 'WhatsApp', v: `+${CONTACT.whatsapp.replace(/\D/g, '')}`, href: `https://wa.me/${CONTACT.whatsapp.replace(/\D/g, '')}` },
  CONTACT.email && { k: 'Email', v: CONTACT.email, href: `mailto:${CONTACT.email}` },
  { k: 'Site address', v: CONTACT.siteAddress, href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(CONTACT.mapQuery)}` },
  CONTACT.officeAddress && { k: 'Office', v: CONTACT.officeAddress },
  { k: 'Approval', v: CONTACT.approval },
].filter(Boolean);
document.querySelector('.contact-list').innerHTML = rows.map((r) => `
  <div class="c-row"><dt>${r.k}</dt><dd>${r.href ? `<a href="${r.href}" ${r.href.startsWith('http') ? 'target="_blank" rel="noopener"' : ''}>${r.v}</a>` : r.v}</dd></div>`).join('');
document.querySelector('.map-embed').src = `https://maps.google.com/maps?q=${encodeURIComponent(CONTACT.mapQuery)}&z=13&output=embed`;
document.querySelectorAll('[data-contact-cta]').forEach((a) => {
  if (CONTACT.whatsapp) a.href = `https://wa.me/${CONTACT.whatsapp.replace(/\D/g, '')}`;
  else if (CONTACT.phone) a.href = telHref(CONTACT.phone);
});

const plotSel = document.querySelector('#f-plot');
for (let i = 1; i <= 20; i++) plotSel.insertAdjacentHTML('beforeend', `<option value="Plot ${i}">Plot ${i}</option>`);
const form = document.querySelector('.enquiry');
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(form));
  const text = [
    'Hello, I am interested in Aadhithya Elite Farm House.',
    `Name: ${d.name}`, `Phone: ${d.phone}`, d.plot && `Interested in: ${d.plot}`, d.visit && `Preferred site visit: ${d.visit}`, d.message && `Message: ${d.message}`,
  ].filter(Boolean).join('\n');
  const note = form.querySelector('.form-note');
  if (CONTACT.whatsapp) {
    window.open(`https://wa.me/${CONTACT.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    note.textContent = 'Opening WhatsApp with your enquiry…';
  } else if (CONTACT.email) {
    location.href = `mailto:${CONTACT.email}?subject=${encodeURIComponent('Enquiry: Aadhithya Elite Farm House')}&body=${encodeURIComponent(text)}`;
    note.textContent = 'Opening your email app…';
  } else {
    navigator.clipboard?.writeText(text);
    note.textContent = 'Thank you! Your enquiry has been copied. Our team contact details will be published here shortly.';
  }
});

function enquire(id, style) {
  plotSel.value = `Plot ${id}`;
  const msg = form.querySelector('#f-msg');
  msg.value = `I'd like details on Plot ${id}${style ? ` (interested in a ${style.toLowerCase()} design)` : ''}.`;
  document.querySelector('#contact').scrollIntoView({ behavior: 'smooth' });
  setTimeout(() => form.querySelector('#f-name').focus({ preventScroll: true }), 700);
}

/* ------------------------------------------------------------ 3D site map (lazy) */
const mapRoot = document.querySelector('#sitemap .map3d');
let mapStarted = false;
const startMap = () => {
  if (mapStarted) return;
  mapStarted = true;
  import('./sitemap3d.js')
    .then((m) => m.initSiteMap(mapRoot, { onEnquire: enquire }))
    .catch((err) => {
      console.error(err);
      mapRoot.querySelector('.map-loading').innerHTML = '<p>Could not load the 3D view.</p><img src="assets/img/brochure/page-4.jpg" alt="Site layout">';
    });
};
new IntersectionObserver(([e], obs) => { if (e.isIntersecting) { startMap(); obs.disconnect(); } }, { rootMargin: '800px' }).observe(mapRoot);

/* ------------------------------------------------------------ misc */
document.querySelector('.year').textContent = new Date().getFullYear();
const header = document.querySelector('.site-header');
addEventListener('scroll', () => header.classList.toggle('scrolled', scrollY > 20), { passive: true });
const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.classList.add('in')), { threshold: 0.15 });
document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

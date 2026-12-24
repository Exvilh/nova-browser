// Local pages for the browser tests.
import http from 'node:http';

const colours = (other) => `<!doctype html><meta charset="utf-8"><title>colores</title>
<style>
  :root { --bg: #fff; --ink: #222; --brand: #0a66c2; --edge: #ddd }
  body { background: var(--bg); color: var(--ink); font: 16px sans-serif }
  #gradient { background: linear-gradient(90deg, #f5f5f5, #e0e7ff); border-bottom: 1px solid var(--edge) }
  #button { background: var(--brand); color: #fff }
  @media (min-width: 1px) { #media { background: #eee; color: #111 } }
  #nested { & span { background: #ffe; color: #333 } }
</style>
<link rel="stylesheet" href="${other}/remote.css">
<div id="gradient">degradado</div><button id="button">botón</button><div id="media">media</div>
<div id="remote">hoja de otro origen</div><div id="inline" style="background-color:#fff;color:#000">en línea</div>
<div id="nested"><span id="span">anidado</span></div><table id="table" bgcolor="#ffffff"><tr><td>tabla</table>
<input id="input" value="texto"><div id="host"></div><div id="late">tardío</div>
<script>
  host.attachShadow({ mode: 'closed' }).innerHTML = '<style>p { background: #fff; color: #000 }</style><p>sombra</p>';
  setTimeout(() => {
    document.body.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    const s = document.createElement('style');
    s.textContent = '#late { background: #fff; color: #111 }';
    document.head.append(s);
  }, 300);
</script>`;
const PAGES = {
  '/dark': '<!doctype html><title>oscura</title><style>body { background: #111; color: #eee }</style><div id="own" style="background:#223">propia</div>',
  '/long': `<!doctype html><meta charset="utf-8"><title>larga</title><style>body { margin: 0; font: 20px/1.6 Georgia } i { display: inline-block; width: 30%; height: 190px; margin: 1%; border-radius: 14px } p { margin: 1% }</style>
<script>keys = []; addEventListener('keydown', (e) => keys.push(e.key), true)</script>${['#ff5f6d,#ffc371', '#2193b0,#6dd5ed', '#cc2b5e,#753a88', '#11998e,#38ef7d', '#f7971e,#ffd200', '#8e2de2,#4a00e0'].map((c) => `<i style="background:linear-gradient(135deg,${c})"></i>`).join('').repeat(6)}`,
  '/plain': '<!doctype html><title>simple</title><p>hola</p>',
};

export async function sites() {
  const other = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/css');
    r.end('#remote { background: #fff; color: #000 }');
  });
  await new Promise((ok) => other.listen(0, '127.0.0.1', ok));
  const seen = [];
  const main = http.createServer((q, r) => {
    seen.push(q.url);
    r.setHeader('content-type', 'text/html; charset=utf-8');
    r.end(PAGES[q.url.split('?')[0]] ?? colours(`http://127.0.0.1:${other.address().port}`));
  });
  await new Promise((ok) => main.listen(0, '127.0.0.1', ok));
  return { seen, url: `http://127.0.0.1:${main.address().port}`, close: () => (other.close(), main.close()) };
}

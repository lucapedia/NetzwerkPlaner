// Frontansicht eines Geräts mit seinen Anschlüssen – wie das echte Gerät von vorn:
// RJ45 in Blöcken zu 12 (ungerade oben, gerade unten), SFP-Ports rechts daneben.
import {S, catOf, portsOf, portUse, portCap, cableColor, trace, portCfg, vlanByVid} from './model.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// opts.pick:   nur freie Ports klickbar, Klick → onPick(port)
// sonst:       belegter Port → onCable(cid), freier Port → onFree(port),
//              Ziehen eines Steckers auf einen freien Port → onMove(cid, end, port)
export function portPanel(devId, {pick = false, onPick, onCable, onFree, onMove, big = false} = {}) {
  const d = S.objects.get(devId), c = catOf(d), use = portUse(S.objects, devId), cap = portCap(c);
  const all = portsOf(c), rj = all.filter(p => !p.startsWith('SFP')), sfp = all.filter(p => p.startsWith('SFP'));
  const root = el('div', 'faceplate' + (big ? ' big' : '') + (pick ? ' picking' : ''));
  root.style.setProperty('--dev', c.color);
  const head = el('header');
  head.append(el('b', '', d.name), el('span', '', c.name));
  root.append(head);

  const jack = p => {
    const u = use.get(p) ?? [], free = u.length < cap;
    const b = el('button', 'jack' + (p.startsWith('SFP') ? ' sfp' : ''), p.replace('SFP', 'S'));
    b.type = 'button';
    if (u.length) {
      b.classList.add('used');
      const col = cableColor(u[0].cable);
      b.style.background = u.length < cap ? `linear-gradient(${col} 50%, #11202e 50%)` : col;
    }
    if (u.some(x => x.cid === S.selId)) b.classList.add('sel');
    const cfg = portCfg(d, p), vl = c.vlans && vlanByVid(S.objects, cfg.vlan);
    if (vl) b.style.setProperty('--vl', vl.color);
    const end = trace(S.objects, devId, p).at(-1);
    const who = u.map(x => {
      const o = x.cable[x.end === 'a' ? 'b' : 'a'];
      return `${x.cable.name || 'Kabel'} → ${S.objects.get(o.dev)?.name ?? '?'} Port ${o.port}`;
    });
    if (u.length && end.cid && end.cid !== u[0].cid) who.push(`durchverbunden bis ${S.objects.get(end.dev)?.name} Port ${end.port}`);
    const info = [cfg.desc, c.vlans && (cfg.vlan || cfg.tagged) ? `VLAN ${cfg.vlan ?? 1}${cfg.tagged?.length ? `, tagged ${cfg.tagged.join(', ')}` : ''}` : ''].filter(Boolean);
    b.title = `Port ${p}${info.length ? ` (${info.join('; ')})` : ''}: ${who.join(', ') || 'frei'}`;
    b.setAttribute('aria-label', b.title);
    if (pick) {
      b.disabled = !free;
      b.onclick = () => onPick(p);
      return b;
    }
    b.onclick = () => u.length ? onCable?.(u.at(-1).cid) : onFree?.(p);
    if (u.length && onMove && !S.viewing) {
      b.draggable = true;
      b.ondragstart = e => e.dataTransfer.setData('text/plain', JSON.stringify({cid: u.at(-1).cid, end: u.at(-1).end}));
    }
    if (free && onMove && !S.viewing) {
      b.ondragover = e => { e.preventDefault(); b.classList.add('drop'); };
      b.ondragleave = () => b.classList.remove('drop');
      b.ondrop = e => {
        e.preventDefault();
        b.classList.remove('drop');
        const {cid, end} = JSON.parse(e.dataTransfer.getData('text/plain'));
        onMove(cid, end, p);
      };
    }
    return b;
  };

  const blocks = el('div', 'fp-blocks');
  for (let i = 0; i < rj.length; i += 12) {
    const chunk = rj.slice(i, i + 12), blk = el('div', 'fp-block' + (rj.length <= 4 ? ' one' : ''));
    chunk.forEach(p => blk.append(jack(p)));
    blocks.append(blk);
  }
  if (sfp.length) {
    const blk = el('div', 'fp-block' + (sfp.length <= 2 ? ' one' : ''));
    sfp.forEach(p => blk.append(jack(p)));
    blocks.append(blk);
  }
  root.append(blocks);
  return root;
}

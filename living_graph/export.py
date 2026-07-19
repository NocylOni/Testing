"""Exports: Obsidian-style markdown vault and a self-contained HTML explorer.

* Obsidian export writes one note per entity with [[wikilinks]], current facts
  up top and the full expired-fact history below — drop the folder into an
  Obsidian vault and the graph view lights up.
* HTML export is a single file, zero external dependencies: a force-directed
  Maltego-style canvas with a record-time slider, so you can scrub through
  what the system knew at any moment.
"""

from __future__ import annotations

import json
import os
import re
from typing import Dict

from .engine import LivingGraph


def _safe_filename(label: str) -> str:
    return re.sub(r"[^\w\s.-]", "", label).strip() or "untitled"


def export_obsidian(graph: LivingGraph, vault_dir: str) -> int:
    """Write one markdown note per node. Returns number of notes written."""
    os.makedirs(vault_dir, exist_ok=True)
    store = graph.store
    count = 0
    for node in store.nodes():
        lines = [
            "---",
            f"id: {node.id}",
            f"type: {node.type}",
            f"created: {node.created_at}",
            "---",
            "",
            f"# {node.label}",
            "",
            "## Current facts",
            "",
        ]
        current = store.neighbors(node.id, current_only=True)
        if not current:
            lines.append("*(none)*")
        for edge, other in current:
            if edge.subject_id == node.id:
                lines.append(
                    f"- **{edge.predicate}** → [[{_safe_filename(other.label)}]]"
                    f"  `since {edge.valid_from[:10]}`"
                )
            else:
                lines.append(
                    f"- [[{_safe_filename(other.label)}]] → **{edge.predicate}** → this"
                    f"  `since {edge.valid_from[:10]}`"
                )
        expired = [
            (e, o)
            for e, o in store.neighbors(node.id, current_only=False)
            if not e.is_current
        ]
        if expired:
            lines += ["", "## History (expired facts — kept, never deleted)", ""]
            for edge, other in expired:
                arrow = (
                    f"**{edge.predicate}** → [[{_safe_filename(other.label)}]]"
                    if edge.subject_id == node.id
                    else f"[[{_safe_filename(other.label)}]] → **{edge.predicate}** → this"
                )
                lines.append(
                    f"- ~~{arrow}~~  "
                    f"`valid {edge.valid_from[:10]} → {(edge.valid_to or '?')[:10]}`, "
                    f"`learned {edge.recorded_at[:10]}, "
                    f"invalidated {(edge.invalidated_at or '?')[:10]}`"
                )
        lines += ["", "## Provenance", ""]
        episode_ids = sorted(
            {eid for e, _ in store.neighbors(node.id, current_only=False)
             for eid in e.episodes}
        )
        for eid in episode_ids:
            ep = store.get_episode(eid)
            if ep:
                snippet = ep.content[:120].replace("\n", " ")
                lines.append(f"- `{ep.recorded_at}` **{ep.kind}** from *{ep.source}*: {snippet}")
        path = os.path.join(vault_dir, _safe_filename(node.label) + ".md")
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        count += 1
    return count


_HTML_TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Living Knowledge Graph</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; font:13px/1.4 -apple-system, "Segoe UI", sans-serif;
         background:#101418; color:#dbe2ea; overflow:hidden; }
  #bar { position:fixed; top:0; left:0; right:0; padding:10px 16px;
         background:#161c22cc; backdrop-filter:blur(6px); z-index:2;
         display:flex; gap:16px; align-items:center; border-bottom:1px solid #232b33; }
  #bar h1 { font-size:14px; margin:0; font-weight:600; color:#8ab4f8; }
  #bar label { display:flex; gap:8px; align-items:center; }
  input[type=range] { width:260px; }
  #time { font-variant-numeric:tabular-nums; color:#9fb0c0; min-width:170px; }
  canvas { display:block; }
  #panel { position:fixed; right:0; top:49px; bottom:0; width:340px;
           background:#141a20ee; border-left:1px solid #232b33; padding:14px;
           overflow-y:auto; display:none; z-index:2; }
  #panel h2 { font-size:13px; margin:0 0 8px; color:#8ab4f8; }
  #panel .fact { margin:8px 0; padding:8px; background:#1b232b; border-radius:6px; }
  #panel .expired { opacity:.55; text-decoration:line-through; }
  #panel .meta { color:#8494a5; font-size:11px; text-decoration:none; display:block; margin-top:4px; }
  #panel .snip { color:#b8c6d4; font-size:11px; font-style:italic; margin-top:4px; }
  .pill { display:inline-block; padding:1px 7px; border-radius:9px; font-size:10px;
          background:#233140; color:#9cc4ee; margin-left:6px; }
</style>
</head>
<body>
<div id="bar">
  <h1>◉ Living Knowledge Graph</h1>
  <label>as known at <input id="slider" type="range" min="0" max="1000" value="1000">
  <span id="time"></span></label>
  <label><input id="showExpired" type="checkbox" checked> show expired</label>
  <span id="stats"></span>
</div>
<div id="panel"></div>
<canvas id="c"></canvas>
<script>
const DATA = __DATA__;
const canvas = document.getElementById('c'), ctx = canvas.getContext('2d');
let W, H; function resize(){ W=canvas.width=innerWidth; H=canvas.height=innerHeight; }
addEventListener('resize', resize); resize();

const nodes = DATA.nodes.map(n => ({...n,
  x: W/2 + (Math.random()-.5)*W*0.6, y: H/2 + (Math.random()-.5)*H*0.6, vx:0, vy:0}));
const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
const edges = DATA.edges;
const times = edges.flatMap(e => [e.recorded_at, e.invalidated_at]).filter(Boolean).sort();
const t0 = times.length ? Date.parse(times[0]) - 1000 : Date.now();
const t1 = times.length ? Date.parse(times[times.length-1]) + 1000 : Date.now();

const slider = document.getElementById('slider');
const showExpired = document.getElementById('showExpired');
let selected = null;

function knownAt(){ return t0 + (t1-t0) * (slider.value/1000); }
function visibleEdges(){
  const t = knownAt();
  return edges.filter(e => {
    const rec = Date.parse(e.recorded_at);
    if (rec > t) return false;
    const inv = e.invalidated_at ? Date.parse(e.invalidated_at) : null;
    const expiredAtT = inv !== null && inv <= t;
    return expiredAtT ? showExpired.checked : true;
  }).map(e => ({...e, expired: e.invalidated_at && Date.parse(e.invalidated_at) <= t}));
}

const TYPE_COLORS = {person:'#e8a54b', organization:'#5b9bd5', place:'#6dbf6d',
  technology:'#b57edc', concept:'#8494a5', entity:'#8ab4f8'};

function tick(){
  const vis = visibleEdges();
  const activeIds = new Set(vis.flatMap(e => [e.subject_id, e.object_id]));
  const active = nodes.filter(n => activeIds.has(n.id));
  // forces
  for (const a of active){
    a.vx += (W/2 - a.x)*0.0004; a.vy += ((H+50)/2 - a.y)*0.0004;
    for (const b of active){ if (a===b) continue;
      let dx=a.x-b.x, dy=a.y-b.y, d2=dx*dx+dy*dy+40, f=1400/d2;
      a.vx += dx*f*0.02; a.vy += dy*f*0.02; }
  }
  for (const e of vis){
    const a=byId[e.subject_id], b=byId[e.object_id]; if(!a||!b) continue;
    let dx=b.x-a.x, dy=b.y-a.y, d=Math.sqrt(dx*dx+dy*dy)||1, f=(d-130)*0.002;
    a.vx += dx/d*f*d*0.01; a.vy += dy/d*f*d*0.01;
    b.vx -= dx/d*f*d*0.01; b.vy -= dy/d*f*d*0.01;
  }
  for (const n of active){ n.vx*=0.85; n.vy*=0.85; n.x+=n.vx; n.y+=n.vy; }
  draw(vis, active);
  requestAnimationFrame(tick);
}

function draw(vis, active){
  ctx.clearRect(0,0,W,H);
  const t = knownAt();
  document.getElementById('time').textContent = new Date(t).toISOString().replace('T',' ').slice(0,19)+'Z';
  const cur = vis.filter(e=>!e.expired).length, exp = vis.filter(e=>e.expired).length;
  document.getElementById('stats').textContent =
    `${active.length} nodes · ${cur} current edges · ${exp} expired shown`;
  for (const e of vis){
    const a=byId[e.subject_id], b=byId[e.object_id]; if(!a||!b) continue;
    ctx.beginPath(); ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y);
    ctx.setLineDash(e.expired ? [5,5] : []);
    ctx.strokeStyle = e.expired ? '#5a3b3b' : '#3d4b59';
    ctx.lineWidth = e.expired ? 1 : 1.6; ctx.stroke(); ctx.setLineDash([]);
    const mx=(a.x+b.x)/2, my=(a.y+b.y)/2;
    ctx.fillStyle = e.expired ? '#7d5a5a' : '#7f93a8';
    ctx.font='10px sans-serif'; ctx.textAlign='center';
    ctx.fillText(e.predicate, mx, my-4);
    // arrowhead
    const ang=Math.atan2(b.y-a.y,b.x-a.x);
    ctx.beginPath();
    ctx.moveTo(b.x-Math.cos(ang)*16, b.y-Math.sin(ang)*16);
    ctx.lineTo(b.x-Math.cos(ang-0.4)*24, b.y-Math.sin(ang-0.4)*24);
    ctx.lineTo(b.x-Math.cos(ang+0.4)*24, b.y-Math.sin(ang+0.4)*24);
    ctx.closePath(); ctx.fillStyle=e.expired?'#5a3b3b':'#3d4b59'; ctx.fill();
  }
  for (const n of active){
    ctx.beginPath(); ctx.arc(n.x,n.y,10,0,7);
    ctx.fillStyle = TYPE_COLORS[n.type] || TYPE_COLORS.entity;
    ctx.fill();
    if (selected===n.id){ ctx.strokeStyle='#fff'; ctx.lineWidth=2; ctx.stroke(); }
    ctx.fillStyle='#dbe2ea'; ctx.font='11px sans-serif'; ctx.textAlign='center';
    ctx.fillText(n.label, n.x, n.y+22);
  }
}

canvas.addEventListener('click', ev => {
  const hit = nodes.find(n => (n.x-ev.clientX)**2 + (n.y-ev.clientY)**2 < 200);
  selected = hit ? hit.id : null;
  const panel = document.getElementById('panel');
  if (!hit){ panel.style.display='none'; return; }
  const t = knownAt();
  const rel = edges.filter(e => (e.subject_id===hit.id || e.object_id===hit.id)
    && Date.parse(e.recorded_at) <= t);
  panel.style.display='block';
  panel.innerHTML = `<h2>${hit.label}<span class="pill">${hit.type}</span></h2>` +
    rel.map(e => {
      const expired = e.invalidated_at && Date.parse(e.invalidated_at) <= t;
      const s = byId[e.subject_id]?.label, o = byId[e.object_id]?.label;
      return `<div class="fact ${expired?'expired':''}">
        <b>${s}</b> —${e.predicate}→ <b>${o}</b>
        <span class="meta">valid ${e.valid_from.slice(0,10)} → ${e.valid_to ? e.valid_to.slice(0,10) : 'now'}
        · learned ${e.recorded_at.slice(0,16).replace('T',' ')}
        ${e.invalidated_at ? '· invalidated '+e.invalidated_at.slice(0,16).replace('T',' ') : ''}</span>
        ${e.snippet ? `<div class="snip">“${e.snippet}”</div>` : ''}
      </div>`;
    }).join('') || '<i>no facts known at this time</i>';
});
let drag=null;
canvas.addEventListener('mousedown', ev => {
  drag = nodes.find(n => (n.x-ev.clientX)**2 + (n.y-ev.clientY)**2 < 200) || null; });
canvas.addEventListener('mousemove', ev => { if(drag){ drag.x=ev.clientX; drag.y=ev.clientY; drag.vx=drag.vy=0; }});
addEventListener('mouseup', () => drag=null);
tick();
</script>
</body>
</html>
"""


def export_html(graph: LivingGraph, out_path: str) -> str:
    """Write a single-file interactive explorer. Returns the path written."""
    payload: Dict = {
        "nodes": [n.to_dict() for n in graph.store.nodes()],
        "edges": [e.to_dict() for e in graph.store.edges()],
    }
    html = _HTML_TEMPLATE.replace("__DATA__", json.dumps(payload))
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path

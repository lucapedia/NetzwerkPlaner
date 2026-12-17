# Exportiert die Blender-Welt für den NetzwerkPlaner. In Blender ausführen (Scripting-Tab oder MCP):
#   exec(open(r'E:\Uni\HiWi\NetzwerkPlaner\tools\blender_export.py').read())
# Probelauf in einen anderen Ordner ohne glTF: vorher OUT_DIR = r'C:\...' und SKIP_GLB = True setzen.
#
# - Referenzobjekte Floor1, Floor2, ... geben die Etagenhöhen vor (Z der Fläche); fehlen sie, gilt FLOOR_Z.
# - Jedes sichtbare Objekt gehört zu der höchsten Etage, deren Höhe seine Unterkante erreicht (0,6 m Toleranz).
# - public/site/<etage>.glb: Weltkoordinaten, Modifier angewendet (Curve to Tube der Trassen usw.).
# - public/site/<etage>.svg: Grundriss als Vektorzeichnung, für die 2D-Draufsicht. Waagerechter Schnitt CUT m über
#   dem Boden: geschnittene Wände und Stützen gefüllt, alles darunter (Böden, Möbel) als Draufsicht mit Kanten.
# - public/site/trays.json: Kurven "TrasseSpline…" als Trassen (Punkte in Three.js-Koordinaten). Eigenschaft "typ"
#   am Objekt wählt den Trassentyp (rinne, kanal, rohr, schacht), sonst rinne. Der Planer übernimmt sie auf Knopfdruck.
# - public/site/landmarks.json: benannte Objekte (z. B. Tisch, Werkbank) als Umriss + Beschriftung in der Draufsicht.
# Die ausgegebenen Werte (elevation, plan) in public/config.js eintragen.
import bpy, bmesh, json, os, re
from mathutils import Vector

OUT = globals().get('OUT_DIR', r'E:\Uni\HiWi\NetzwerkPlaner\public\site')
SKIP_GLB = globals().get('SKIP_GLB', False)
IDS = ['eg', 'og', 'og2', 'og3']
FLOOR_Z = [0.0, 5.14]  # ponytail: von Hand, nur falls Floor1, Floor2 … fehlen
PX_PER_M = 80          # SVG-Größe; 80 px/m hält die Halle unter 4096 px (Texturgrenze vieler GPUs)
CUT = 1.2              # Schnitthöhe des Grundrisses über dem Boden
BIG = 3.0              # ab dieser Schnittfläche (m²) gilt ein Körper als massiv und wird schraffiert
TOL = 0.6
TRAY = re.compile(r'^TrasseSpline')
# Keine Beschriftung: Blender-Standardnamen und Trassen (die zeichnet der Planer selbst)
DEFAULT = re.compile(r'^(Cube|Plane|Cylinder|Sphere|Cone|Torus|Circle|BezierCurve|NurbsPath|Curve|Text|mesh|Mesh|Empty|Trasse|CTRL_|Door|Handle)')

sc = bpy.context.scene
dg = bpy.context.evaluated_depsgraph_get()
refs = sorted((o for o in sc.objects if re.match(r'^Floor\d+$', o.name)), key=lambda o: int(o.name[5:]))
floors = [dict(id=IDS[i], ref=o.name, z=round((o.matrix_world @ Vector(o.bound_box[0])).z, 3)) for i, o in enumerate(refs)] \
    or [dict(id=IDS[i], ref=None, z=z) for i, z in enumerate(FLOOR_Z)]
trays = [o for o in sc.objects if o.type == 'CURVE' and TRAY.match(o.name)]
items = [o for o in sc.objects if o.type in {'MESH', 'CURVE'} and o.visible_get() and o not in refs and o not in trays]

def bbox(o):
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    return Vector(map(min, *pts)), Vector(map(max, *pts))

def floor_of(o):
    zmin = bbox(o)[0].z
    return [f for f in floors if zmin >= f['z'] - TOL][-1:] or floors[:1]

byFloor = {f['id']: [o for o in items if floor_of(o)[0] is f] for f in floors}
lo = Vector(map(min, *(bbox(o)[0] for o in items)))
hi = Vector(map(max, *(bbox(o)[1] for o in items)))
cx, cy, w, d = (lo.x + hi.x) / 2, (lo.y + hi.y) / 2, hi.x - lo.x + 1, hi.y - lo.y + 1  # 0,5 m Rand

# ---- glTF ----
if not SKIP_GLB:
    sel = bpy.context.selected_objects[:]
    active = bpy.context.view_layer.objects.active
    for f in floors:
        bpy.ops.object.select_all(action='DESELECT')
        for o in byFloor[f['id']]: o.select_set(True)
        bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, f['id'] + '.glb'), use_selection=True,
                                  export_apply=True, export_yup=True, export_cameras=False, export_lights=False)
    bpy.ops.object.select_all(action='DESELECT')
    for o in sel: o.select_set(True)
    bpy.context.view_layer.objects.active = active

# ---- Grundrisse (SVG) ----
X0, Y0 = cx - w / 2, cy + d / 2  # Bild oben = Norden (größtes Blender-y), wie die Draufsicht im Planer
px = lambda v: f'{(v.x - X0) * PX_PER_M:.1f},{(Y0 - v.y) * PX_PER_M:.1f}'
key = lambda v: (round(v.x, 4), round(v.y, 4))

def world_bmesh(o):
    me = o.evaluated_get(dg).to_mesh()
    bm = bmesh.new()
    if me: bm.from_mesh(me)
    bm.transform(o.matrix_world)
    o.evaluated_get(dg).to_mesh_clear()
    return bm

def loops(segs):
    # Schnittkanten zu geschlossenen Zügen verketten; offene Reste bleiben als Linie
    nb = {}
    for a, b in segs:
        nb.setdefault(key(a), []).append((key(b), b))
        nb.setdefault(key(b), []).append((key(a), a))
    used, out = set(), []
    for a, b in segs:
        if (key(a), key(b)) in used: continue
        chain, cur, prev = [a, b], key(b), key(a)
        used |= {(key(a), key(b)), (key(b), key(a))}
        while cur != key(a):
            nxt = next(((k, v) for k, v in nb.get(cur, []) if (cur, k) not in used), None)
            if not nxt: break
            used |= {(cur, nxt[0]), (nxt[0], cur)}
            chain.append(nxt[1])
            prev, cur = cur, nxt[0]
        out.append((chain, cur == key(a)))
    return out

def plan_svg(f):
    cut, faces, sections = f['z'] + CUT, [], []
    for o in items:
        a, b = bbox(o)
        if a.z > cut: continue
        bm = world_bmesh(o)
        up = [p for p in bm.faces if p.normal.z > 0.3 and max(v.co.z for v in p.verts) < cut]
        upset = set(up)
        for p in up:  # Draufsicht: nach oben zeigende Flächen unter der Schnitthöhe, mit Außenkanten
            edges = [e for e in p.edges if sum(q in upset for q in e.link_faces) == 1]
            faces.append((max(v.co.z for v in p.verts), [v.co.copy() for v in p.verts], [(e.verts[0].co.copy(), e.verts[1].co.copy()) for e in edges]))
        if b.z > cut:  # geschnitten: Schnittfläche gefüllt
            r = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, cut), plane_no=(0, 0, 1))
            segs = [(e.verts[0].co.copy(), e.verts[1].co.copy()) for e in r['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
            if segs: sections.append(loops(segs))
        bm.free()
    # Malerverfahren: tiefere Flächen zuerst, Böden hell, Möbel weiß mit kräftiger Kante, Tieferes (Etage darunter) blass
    faces.sort(key=lambda x: x[0])
    S = []
    for z, poly, edges in faces:
        h = z - f['z']
        fill, line, lw = ('#e9ecee', '#d3d8dc', 1) if h < -0.3 else ('#f6f6f3', '#c4cacf', 1) if h < 0.08 else ('#ffffff', '#6f7b87', 1.6)
        S.append(f'<path d="M{"L".join(px(v) for v in poly)}Z" fill="{fill}" stroke="{fill}" stroke-width="1"/>')
        if edges: S.append(f'<path d="{"".join(f"M{px(a)}L{px(b)}" for a, b in edges)}" fill="none" stroke="{line}" stroke-width="{lw}" stroke-linecap="round"/>')
    area = lambda c: abs(sum(a.x * b.y - b.x * a.y for a, b in zip(c, c[1:] + c[:1]))) / 2
    for obj in sections:
        # je Schnittzug: massive Baukörper (große Fläche) schraffiert, Wände und Stützen voll
        # ponytail: Löcher (Innenhöfe) werden nach Fläche wie eigene Züge behandelt; reicht für Kastenmodelle
        for big in (True, False):
            d_ = ''.join(f'M{"L".join(px(v) for v in c)}Z' for c, ok in obj if ok and (area(c) > BIG) == big)
            if d_: S.append(f'<path d="{d_}" fill="{"url(#hatch)" if big else "#26303b"}" fill-rule="evenodd" stroke="#26303b" stroke-width="{3 if big else 1}"/>')
        open_ = ''.join(f'M{"L".join(px(v) for v in c)}' for c, ok in obj if not ok)
        if open_: S.append(f'<path d="{open_}" fill="none" stroke="#26303b" stroke-width="2.5"/>')
    W, H = round(w * PX_PER_M), round(d * PX_PER_M)
    with open(os.path.join(OUT, f['id'] + '.svg'), 'w', encoding='utf-8') as fh:
        fh.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" stroke-linejoin="round">'
                 '<defs><pattern id="hatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">'
                 '<rect width="14" height="14" fill="#dde1e5"/><path d="M0 0V14" stroke="#9aa4ae" stroke-width="2"/></pattern></defs>'
                 + ''.join(S) + '</svg>')
    return len(faces), sum(len(s) for s in sections)

planStats = {f['id']: plan_svg(f) for f in floors}

# ---- Trassen ----
def tray_points(o):
    # ausgewertete Kurve (NURBS gerundet), in Three.js-Koordinaten; gerade Zwischenpunkte fallen weg
    me = o.evaluated_get(dg).to_mesh()
    pts = [o.matrix_world @ v.co for v in me.vertices]
    o.evaluated_get(dg).to_mesh_clear()
    out = []
    for p in pts:
        if out and (p - out[-1]).length < 0.01: continue
        if len(out) > 1 and (out[-1] - out[-2]).normalized().dot((p - out[-1]).normalized()) > 0.9998: out[-1] = p
        else: out.append(p)
    return [[round(p.x, 3), round(p.z, 3), round(-p.y, 3)] for p in out]

trayList = [dict(id='blender:' + o.name, name=o.name, type=o.get('typ', 'rinne'), points=tray_points(o)) for o in trays]
with open(os.path.join(OUT, 'trays.json'), 'w', encoding='utf-8') as fh:
    json.dump(trayList, fh, ensure_ascii=False, indent=1)

# ---- Beschriftungen ----
# ponytail: achsparallele Bounding Box; schräg gestellte Möbel bekommen einen zu großen Umriss
marks = []
for o in items:
    if DEFAULT.match(o.name): continue
    a, b = bbox(o)
    marks.append(dict(floor=floor_of(o)[0]['id'], name=re.sub(r'\.\d+$', '', o.name), id=o.name,
                      center=[round((a.x + b.x) / 2, 3), round(-(a.y + b.y) / 2, 3)],
                      size=[round(b.x - a.x, 3), round(b.y - a.y, 3)], top=round(b.z, 3)))
with open(os.path.join(OUT, 'landmarks.json'), 'w', encoding='utf-8') as fh:
    json.dump(marks, fh, ensure_ascii=False, indent=1)

print(json.dumps(dict(floors=floors, plan=dict(center=[round(cx, 3), round(-cy, 3)], width=round(w, 3), height=round(d, 3)),
                      objects={k: len(v) for k, v in byFloor.items()}, planStats=planStats,
                      trays={t['name']: len(t['points']) for t in trayList}, landmarks=[m['id'] for m in marks])))

// Fest eingebauter Standort. Koordinaten in Metern: x = Ost, z = Süd, y = oben.
//
// Erzeugt mit tools/blender_export.py (in Blender ausführen); die ausgegebenen Werte hier eintragen.
// elevation: Z der Referenzobjekte Floor1, Floor2, ... in Blender.
// model: glTF aus Blender (public/site/*.glb) in Weltkoordinaten, Modifier angewendet. null = Platzhalter aus OUTLINE.
// plan:  2D-Grundriss (SVG) für die Draufsicht. center = Bildmitte [x, z], width = Bildbreite in m, rot = Drehung in Grad.
const PLAN = {center: [-2.861, 4.294], width: 33.482, rot: 0};
export const FLOORS = [
  {id: 'eg', name: 'Halle',         short: 'EG', elevation: 0,     height: 5.14, model: 'site/eg.glb', plan: {...PLAN, src: 'site/eg.svg'}},
  {id: 'og', name: 'Obergeschoss',  short: 'OG', elevation: 5.14,  height: 1.7,  model: 'site/og.glb', plan: {...PLAN, src: 'site/og.svg'}},
];

// Umriss = Bounding Box der Blender-Welt in Three.js-Koordinaten (Blender x, -y). Dient für Kamera-Start und Platzhalter.
// ponytail: von Hand aus Blender übernommen; nach größeren Umbauten der Welt neu eintragen
export const OUTLINE = [[-19.1, -18.28], [13.38, -18.28], [13.38, 26.87], [-19.1, 26.87]];

// Standard-Arbeitshöhe über Boden für Trassen und freie Kabelpunkte
export const WORK_HEIGHT = 2.7;

// Gerätekatalog. Preise sind Platzhalter.
// size = [Breite, Höhe, Tiefe] m · mount/height = Standard beim Platzieren in der Draufsicht
// ports/sfp = Anschlüsse · passive = Durchgangsport (Dose, Patchfeld: je Port vorn + hinten)
// ru = Höheneinheiten, falls im Rack einbaubar · units = ist selbst ein Rack mit so vielen HE
// cfg = einstellbar am Gerät (Portanzahl aus cfg.ports, PoE an/aus); Name, Preis (pricePort) und Größe ergeben sich daraus
// shape = einfache Form statt Kasten: disc, dome, bullet
// poe: braucht PoE-Versorgung, poeOut: liefert PoE an allen Kupferports, vlans: Ports mit VLAN-Einstellung
export const CATALOG = [
  {id: 'rack42',   group: 'Racks',       name: 'Serverschrank 42 HE',  short: 'RACK', price: 900, size: [.6, 2.0, 1.0],    color: '#3d4b5c', mount: 'floor',   height: 0,   units: 42},
  {id: 'rack12',   group: 'Racks',       name: 'Wandschrank 12 HE',    short: 'RACK', price: 280, size: [.6, .64, .45],    color: '#3d4b5c', mount: 'wall',    height: 1.4, units: 12},
  {id: 'gateway',  group: 'Netzwerk',    name: 'Gateway / Router',     short: 'GW',   price: 450, size: [.44, .044, .3],   color: '#2f7d5b', mount: 'floor',   height: 0,   ru: 1, ports: 8, sfp: 2, vlans: true},
  {id: 'switch48', group: 'Netzwerk',    name: 'Switch 48 Port PoE',   short: 'SW',   price: 900, size: [.44, .044, .35],  color: '#24547f', mount: 'floor',   height: 0,   ru: 1, ports: 48, sfp: 4, poeOut: true, vlans: true},
  {id: 'switch24', group: 'Netzwerk',    name: 'Switch 24 Port PoE',   short: 'SW',   price: 420, size: [.44, .044, .3],   color: '#24547f', mount: 'floor',   height: 0,   ru: 1, ports: 24, sfp: 2, poeOut: true, vlans: true},
  {id: 'switch-u', group: 'Netzwerk',    name: 'Switch unmanaged',     short: 'SW',   pricePort: 4,                    color: '#3b6f9e', mount: 'floor',   height: .75, ports: 8, cfg: {ports: [5, 8, 16, 24]}},
  {id: 'switch8',  group: 'Netzwerk',    name: 'Switch 8 Port',        short: 'SW',   price: 90,  size: [.2, .03, .12],    color: '#24547f', mount: 'floor',   height: .75, ports: 8, vlans: true},
  {id: 'patch24',  group: 'Netzwerk',    name: 'Patchfeld 24 Port',    short: 'PF',   price: 70,  size: [.44, .044, .12],  color: '#6b7787', mount: 'floor',   height: 0,   ru: 1, ports: 24, passive: true},
  {id: 'server',   group: 'Netzwerk',    name: 'Server 2 HE',          short: 'SRV',  price: 3200, size: [.44, .088, .7],  color: '#4a4f75', mount: 'floor',   height: 0,   ru: 2, ports: 4},
  {id: 'ups',      group: 'Netzwerk',    name: 'USV 2 HE',             short: 'USV',  price: 650, size: [.44, .088, .5],   color: '#4f5a50', mount: 'floor',   height: 0,   ru: 2, ports: 1},
  {id: 'ap',       group: 'WLAN',        name: 'Access Point Decke',   short: 'AP',   price: 180, size: [.2, .05, .2],     color: '#2a6fdb', mount: 'ceiling', height: 2.9, ports: 1, poe: true, shape: 'disc'},
  {id: 'ap-wall',  group: 'WLAN',        name: 'Access Point Wand',    short: 'AP',   price: 160, size: [.15, .04, .1],    color: '#2a6fdb', mount: 'wall',    height: 2.2, ports: 1, poe: true, shape: 'disc'},
  {id: 'cam-dome', group: 'Sicherheit',  name: 'Dome-Kamera',          short: 'CAM',  price: 220, size: [.15, .1, .15],    color: '#b8622a', mount: 'ceiling', height: 2.9, ports: 1, poe: true, shape: 'dome'},
  {id: 'cam-wall', group: 'Sicherheit',  name: 'Bullet-Kamera',        short: 'CAM',  price: 190, size: [.08, .18, .08],   color: '#b8622a', mount: 'wall',    height: 2.5, ports: 1, poe: true, shape: 'bullet'},
  {id: 'outlet',   group: 'Anschlüsse',  name: 'Netzwerkdose 2-fach',  short: 'DOSE', price: 18,  size: [.08, .08, .04],   color: '#7f8a96', mount: 'wall',    height: .3,  ports: 2, passive: true},
  {id: 'pc',       group: 'Endgeräte',   name: 'Arbeitsplatz-PC',      short: 'PC',   price: 0,   size: [.2, .45, .45],    color: '#56606b', mount: 'floor',   height: 0,   ports: 1},
  {id: 'phone',    group: 'Endgeräte',   name: 'IP-Telefon',           short: 'TEL',  price: 120, size: [.2, .1, .2],      color: '#56606b', mount: 'floor',   height: .75, ports: 2, poe: true},
  {id: 'printer',  group: 'Endgeräte',   name: 'Drucker',              short: 'DR',   price: 0,   size: [.5, .4, .45],     color: '#56606b', mount: 'floor',   height: 0,   ports: 1},
];

// Kabeltypen: price = € pro Meter, slack = Zuschlag in m pro Kabel (Service-Schleife, Anschluss)
export const CABLES = {
  cat6a: {name: 'Cat 6a Verlegekabel', price: 1.1, slack: 2, color: '#2a6fdb'},
  cat7:  {name: 'Cat 7 Verlegekabel',  price: 1.4, slack: 2, color: '#7b4fd6'},
  fiber: {name: 'LWL OM4',             price: 2.6, slack: 3, color: '#e0a400'},
  patch: {name: 'Patchkabel Cat 6a',   price: 2.0, slack: 0.3, color: '#18a37a'},
};

// Trassentypen: price = € pro Meter, w/h = Querschnitt in m
export const TRAYS = {
  rinne:   {name: 'Kabelrinne',   price: 24, w: .3,  h: .06, color: '#9aa6b2'},
  kanal:   {name: 'Kabelkanal',   price: 11, w: .1,  h: .06, color: '#b5bdc6'},
  rohr:    {name: 'Leerrohr',     price: 4,  w: .05, h: .05, color: '#c3b49a'},
  schacht: {name: 'Steigschacht', price: 0,  w: .4,  h: .4,  color: '#8d97a3'},
};

// Mantelfarben zur Auswahl je Kabel (überschreibt die Farbe des Kabeltyps)
export const CABLE_COLORS = {
  Blau: '#2a6fdb', Gelb: '#e8c100', Grün: '#1f9d55', Rot: '#d1435b', Orange: '#ff8a2a',
  Violett: '#7b4fd6', Grau: '#8a949e', Weiß: '#f2f4f5', Schwarz: '#1b2a3a',
};

// Farben für neue VLANs, der Reihe nach vergeben
export const VLAN_COLORS = ['#2a6fdb', '#1f9d55', '#d99a00', '#7b4fd6', '#d1435b', '#18a3a3', '#b8622a', '#5c6b7a'];

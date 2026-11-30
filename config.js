// Réglages par défaut. Tout se change aussi depuis le bouton ⚙ du site.
window.SKYRADAR_CONFIG = {
  defaultCenter: { lat: 48.8566, lon: 2.3522, label: 'Paris' },
  defaultRadius: 120,
  minRadius: 10,
  maxRadius: 400,
  pollVisibleMs: 15000,     // relevé toutes les 15 s quand l'écran est allumé
  pollHiddenMs: 60000,
  mapStyle: 'https://tiles.openfreemap.org/styles/dark',
  colorFamily: '#ffffff',
  colorOther: '#aab4bf',
  colorDim: '#6b757f',
  trailMinutes: 4,
  maxTrails: 12,
  dimAfterMinutes: 5,
  dimOpacity: 0.35,
  minAltitudeFt: 0,
  hideOnGround: true,
  focusNearest: true,
  focusZoom: 11.2,
  smooth: true,
  smoothMs: 4200
};

// Famille d'avions mise en avant (A320 par défaut)
window.SKYRADAR_FAMILY = {
  name: 'Airbus A320',
  types: ['A318', 'A319', 'A320', 'A321', 'A19N', 'A20N', 'A21N']
};

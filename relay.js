// Adresse du relais quand le site est servi par Netlify (glisser-déposer).
// La fonction Netlify répond sur ce chemin exact, sans redirection à configurer.
(function () {
  var host = location.hostname || '';
  if (/\.netlify\.app$/i.test(host)) {
    window.SKYRADAR_RELAY = location.origin + '/.netlify/functions/relay';
  }
})();

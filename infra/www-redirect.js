// Redirect www to be-fierce.com, keeping the path and query string.
function handler(event) {
  var request = event.request;
  var host = request.headers.host && request.headers.host.value;
  if (host !== 'www.be-fierce.com') return request;

  var parts = [];
  Object.keys(request.querystring).forEach(function (key) {
    var q = request.querystring[key];
    (q.multiValue || [q]).forEach(function (v) { parts.push(v.value === '' ? key : key + '=' + v.value); });
  });
  var location = 'https://be-fierce.com' + request.uri + (parts.length ? '?' + parts.join('&') : '');
  return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: location } } };
}

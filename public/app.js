/**
 * Home page state machine (design §7).
 *
 * Invariants:
 *  - loading-state / empty-state / error-state are mutually exclusive: at most one
 *    exists in the DOM at any time and `data-state` mirrors it.
 *  - empty-state is created ONLY by "GET /api/items -> 2xx with 0 items".
 *    A failed load always lands in error-state, never in empty-state (QR-1).
 *  - nothing protected is rendered before the auth outcome is known (QR-7).
 */
(function () {
  var home = document.querySelector('[data-testid="home"]');
  var list = document.querySelector('[data-testid="data-list"]');

  var TESTID = {
    loading: 'loading-state',
    empty: 'empty-state',
    error: 'error-state',
  };

  function clearStateNodes() {
    Object.keys(TESTID).forEach(function (key) {
      var node = document.querySelector('[data-testid="' + TESTID[key] + '"]');
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
  }

  function mountStateNode(state, text) {
    var node = document.createElement('p');
    node.className = 'state ' + state;
    node.setAttribute('data-testid', TESTID[state]);
    node.textContent = text;
    home.insertBefore(node, list);
  }

  function setState(state, text) {
    clearStateNodes();
    if (TESTID[state]) mountStateNode(state, text);
    home.setAttribute('data-state', state);
  }

  function clearItems() {
    while (list.firstChild) list.removeChild(list.firstChild);
  }

  function renderError() {
    clearItems();
    setState('error', '数据加载失败，请稍后重试');
  }

  function renderEmpty() {
    clearItems();
    setState('empty', '暂无数据');
  }

  function renderItems(items) {
    clearItems();
    items.forEach(function (item) {
      var node = document.createElement('li');
      node.className = 'data-item';
      node.setAttribute('data-testid', 'data-item');
      node.textContent = typeof item === 'string' ? item : JSON.stringify(item);
      list.appendChild(node);
    });
    setState('data', '共 ' + items.length + ' 条');
  }

  function itemsEndpoint() {
    var params = new URLSearchParams(window.location.search);
    // Fault injection is resolved server-side and rejected in production (D6).
    return params.get('simulate') === 'error' ? '/api/items?simulate=error' : '/api/items';
  }

  function load() {
    fetch(itemsEndpoint(), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(function (response) {
        if (response.status === 401 || response.status === 403) {
          window.location.replace('/login');
          return null;
        }
        if (!response.ok) {
          renderError();
          return null;
        }
        return response.json();
      })
      .then(function (body) {
        if (body === null) return;
        var items = body && Array.isArray(body.items) ? body.items : null;
        if (items === null) {
          // A non-array payload is a contract violation, not an empty collection.
          renderError();
          return;
        }
        if (items.length === 0) renderEmpty();
        else renderItems(items);
      })
      .catch(renderError);
  }

  load();
})();

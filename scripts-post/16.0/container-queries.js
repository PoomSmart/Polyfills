// CSS container queries (@container) for iOS < 16
(function () {
    'use strict';
    try {
        if (window.CSS && CSS.supports && CSS.supports('container-type: inline-size')) return;
    } catch (e) {}
    if (window.__pfContainerQueryApplied) return;
    window.__pfContainerQueryApplied = true;

    var ATTR = 'data-pf-cq';
    var MARKER = 'data-pf-container-query';
    var queries = [];        // { id, name, test(w, h) }
    var containerDefs = {};  // selector -> { names: [] }
    var nextId = 0;
    var hasWM = typeof WeakMap === 'function';
    var processed = hasWM ? new WeakMap() : null;
    var supplements = hasWM ? new WeakMap() : null;
    var observed = hasWM ? new WeakMap() : null;
    var ro = null;

    // ---- CSS text parsing ----

    function skipString(css, i) {
        var q = css.charAt(i);
        i++;
        while (i < css.length) {
            var ch = css.charAt(i);
            if (ch === '\\') { i += 2; continue; }
            if (ch === q) return i + 1;
            i++;
        }
        return i;
    }

    function matchBrace(css, open) {
        var depth = 1, i = open + 1;
        while (i < css.length && depth > 0) {
            var ch = css.charAt(i);
            if (ch === '"' || ch === "'") { i = skipString(css, i); continue; }
            if (ch === '/' && css.charAt(i + 1) === '*') {
                var c = css.indexOf('*/', i + 2);
                i = c === -1 ? css.length : c + 2;
                continue;
            }
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
            i++;
        }
        return i;
    }

    // first '{' or ';' at top level (outside strings/parens)
    function findPreludeEnd(css, i, end) {
        var paren = 0;
        while (i < end) {
            var ch = css.charAt(i);
            if (ch === '"' || ch === "'") { i = skipString(css, i); continue; }
            if (ch === '(') paren++;
            else if (ch === ')') paren--;
            else if (paren <= 0 && (ch === '{' || ch === ';')) return i;
            i++;
        }
        return -1;
    }

    function splitTop(str, sep) {
        var out = [], depth = 0, last = 0, i;
        for (i = 0; i < str.length; i++) {
            var ch = str.charAt(i);
            if (ch === '"' || ch === "'") { i = skipString(str, i) - 1; continue; }
            if (ch === '(' || ch === '[') depth++;
            else if (ch === ')' || ch === ']') depth--;
            else if (ch === sep && depth === 0) {
                out.push(str.slice(last, i));
                last = i + 1;
            }
        }
        out.push(str.slice(last));
        return out;
    }

    function collectContainerDecls(selector, block) {
        var re = /(?:^|;)\s*container(-type|-name)?\s*:\s*([^;!}]+)/gi, m, names = [], isContainer = false;
        while ((m = re.exec(block))) {
            var kind = (m[1] || '').toLowerCase(), val = m[2].trim();
            if (kind === '-type') {
                if (!/^normal$/i.test(val)) isContainer = true;
            } else if (kind === '-name') {
                if (!/^none$/i.test(val)) names = names.concat(val.split(/\s+/));
                isContainer = true;
            } else {
                if (/^none$/i.test(val)) continue;
                var parts = val.split('/');
                var n = parts[0].trim();
                if (n && !/^none$/i.test(n)) names = names.concat(n.split(/\s+/));
                isContainer = true;
            }
        }
        if (!isContainer) return;
        var def = containerDefs[selector] || (containerDefs[selector] = { names: [] });
        for (var i = 0; i < names.length; i++)
            if (def.names.indexOf(names[i]) === -1) def.names.push(names[i]);
    }

    function prefixSelector(selector, prefix) {
        return splitTop(selector, ',').map(function (s) {
            s = s.trim();
            if (!s) return s;
            if (/^(:root|html)\b/i.test(s)) return s.replace(/^(:root|html)/i, '$1' + prefix);
            return prefix + ' ' + s;
        }).join(',');
    }

    // ---- container condition ----

    function toPx(v) {
        var m = /^(-?[\d.]+)(px|rem|em)?$/i.exec(String(v).trim());
        if (!m) return NaN;
        var n = parseFloat(m[1]), u = (m[2] || 'px').toLowerCase();
        if (u === 'px') return n;
        var fs = 16;
        try { fs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16; } catch (e) {}
        return n * fs;
    }

    function featureValue(name, w, h) {
        name = name.trim().toLowerCase();
        if (name === 'width' || name === 'inline-size') return w;
        if (name === 'height' || name === 'block-size') return h;
        return NaN;
    }

    function cmp(a, op, b) {
        switch (op) {
            case '<': return a < b;
            case '<=': return a <= b;
            case '>': return a > b;
            case '>=': return a >= b;
            case '=': return a === b;
        }
        return false;
    }

    function isFeatureName(s) {
        return /^(width|height|inline-size|block-size)$/i.test(s.trim());
    }

    function evalFeature(f, w, h) {
        f = f.trim();
        var m = /^(min-|max-)?([a-z-]+)\s*:\s*(.+)$/i.exec(f);
        if (m) {
            if (m[2].toLowerCase() === 'orientation')
                return m[3].trim().toLowerCase() === (h >= w ? 'portrait' : 'landscape');
            var a = featureValue(m[2], w, h), b = toPx(m[3]);
            if (isNaN(a) || isNaN(b)) return false;
            if (m[1] === 'min-') return a >= b;
            if (m[1] === 'max-') return a <= b;
            return a === b;
        }
        m = /^(.+?)\s*(<=|>=|<|>|=)\s*(.+?)(?:\s*(<=|>=|<|>|=)\s*(.+))?$/.exec(f);
        if (!m) return false;
        if (m[4]) {
            var v = featureValue(m[3], w, h);
            return !isNaN(v) && cmp(toPx(m[1]), m[2], v) && cmp(v, m[4], toPx(m[5]));
        }
        if (isFeatureName(m[1])) return cmp(featureValue(m[1], w, h), m[2], toPx(m[3]));
        if (isFeatureName(m[3])) return cmp(toPx(m[1]), m[2], featureValue(m[3], w, h));
        return false;
    }

    function splitKeyword(str, kw) {
        var out = [], depth = 0, last = 0, re = new RegExp('^\\s+' + kw + '\\s+', 'i'), i;
        for (i = 0; i < str.length; i++) {
            var ch = str.charAt(i);
            if (ch === '(') depth++;
            else if (ch === ')') depth--;
            else if (depth === 0) {
                var mm = re.exec(str.slice(i));
                if (mm) {
                    out.push(str.slice(last, i));
                    i += mm[0].length - 1;
                    last = i + 1;
                }
            }
        }
        out.push(str.slice(last));
        return out;
    }

    function evalCond(c, w, h) {
        c = c.trim();
        var parts = splitKeyword(c, 'or');
        if (parts.length > 1) return parts.some(function (p) { return evalCond(p, w, h); });
        parts = splitKeyword(c, 'and');
        if (parts.length > 1) return parts.every(function (p) { return evalCond(p, w, h); });
        if (/^not\s/i.test(c)) return !evalCond(c.slice(3), w, h);
        if (c.charAt(0) === '(' && matchParen(c, 0) === c.length - 1) {
            var inner = c.slice(1, -1).trim();
            if (inner.charAt(0) === '(' || /^not\s/i.test(inner) || /\s(and|or)\s/i.test(inner) && !/[:<>=]/.test(inner.replace(/\([^()]*\)/g, '')))
                return evalCond(inner, w, h);
            return evalFeature(inner, w, h);
        }
        return false;
    }

    function matchParen(s, open) {
        var d = 0, i;
        for (i = open; i < s.length; i++) {
            if (s.charAt(i) === '(') d++;
            else if (s.charAt(i) === ')' && --d === 0) return i;
        }
        return -1;
    }

    function parseContainerPrelude(prelude) {
        var p = prelude.replace(/^@container/i, '').trim();
        var name = null;
        var m = /^([a-z_-][\w-]*)\s*(.*)$/i.exec(p);
        if (m && !/^not$/i.test(m[1]) && m[2]) {
            name = m[1];
            p = m[2];
        }
        var id = 'q' + (nextId++);
        var cond = p;
        queries.push({ id: id, name: name, test: function (w, h) { return evalCond(cond, w, h); } });
        return id;
    }

    function walk(css, start, end, prefix, out) {
        var i = start;
        while (i < end) {
            while (i < end && /\s/.test(css.charAt(i))) i++;
            if (i >= end) break;
            if (css.charAt(i) === '/' && css.charAt(i + 1) === '*') {
                var c = css.indexOf('*/', i + 2);
                i = c === -1 ? end : c + 2;
                continue;
            }
            var stop = findPreludeEnd(css, i, end);
            if (stop === -1) break;
            var prelude = css.slice(i, stop).trim();
            if (css.charAt(stop) === ';') { i = stop + 1; continue; }
            var close = matchBrace(css, stop);
            var bodyStart = stop + 1, bodyEnd = close - 1;
            if (prelude.charAt(0) === '@') {
                var at = (/^@([\w-]+)/.exec(prelude) || [])[1];
                at = at ? at.toLowerCase() : '';
                if (at === 'container') {
                    var id = parseContainerPrelude(prelude);
                    walk(css, bodyStart, bodyEnd, (prefix || '') + '[' + ATTR + '~="' + id + '"]', out);
                } else if (at === 'layer') {
                    walk(css, bodyStart, bodyEnd, prefix, out);
                } else if (at === 'media' || at === 'supports' || at === 'document' || at === '-moz-document' || at === 'scope') {
                    var nested = [];
                    walk(css, bodyStart, bodyEnd, prefix, nested);
                    if (nested.length) out.push(prelude + '{' + nested.join('') + '}');
                }
            } else {
                var block = css.slice(bodyStart, bodyEnd);
                if (prefix) out.push(prefixSelector(prelude, prefix) + '{' + block + '}');
                else collectContainerDecls(prelude, block);
            }
            i = close;
        }
    }

    function extract(css) {
        if (!css || !/@container|container(-type|-name)?\s*:/i.test(css)) return '';
        var out = [];
        walk(css, 0, css.length, '', out);
        return out.join('\n');
    }

    // ---- DOM side ----

    function isPolyfillStyle(node) {
        var a = node.attributes, i;
        for (i = 0; i < a.length; i++) {
            var n = a[i].name;
            if (n.indexOf('data-pf-') === 0 || n.indexOf('data-') === 0 && n.indexOf('polyfill') !== -1) return true;
        }
        return false;
    }

    function inject(anchor, css) {
        if (!css || !anchor.parentNode) return;
        var ex = supplements && supplements.get(anchor);
        if (ex && ex.parentNode) {
            if (ex.textContent !== css) ex.textContent = css;
            return;
        }
        var s = document.createElement('style');
        s.setAttribute(MARKER, '');
        s.textContent = css;
        anchor.parentNode.insertBefore(s, anchor.nextSibling);
        if (supplements) supplements.set(anchor, s);
    }

    function handleText(anchor, css) {
        var extra = extract(css);
        if (extra) inject(anchor, extra);
        scheduleScan();
    }

    function processStyle(node) {
        if (isPolyfillStyle(node) || node.id.indexOf('media-range-') === 0) return;
        var t = node.textContent;
        if (processed && processed.get(node) === t) return;
        if (processed) processed.set(node, t);
        handleText(node, t);
    }

    function processLink(link) {
        if (link.rel !== 'stylesheet' || !link.href || isPolyfillStyle(link)) return;
        if (processed && processed.get(link) === link.href) return;
        if (processed) processed.set(link, link.href);
        var load = window.__pfLoadCssText;
        if (!load) return;
        load(link.href, function (err, css) {
            if (!err && css) handleText(link, css);
        });
    }

    function processTree(root) {
        if (!root || !root.querySelectorAll) return;
        if (root.tagName === 'STYLE') processStyle(root);
        else if (root.tagName === 'LINK') processLink(root);
        var list = root.querySelectorAll('style, link[rel="stylesheet"]'), i;
        for (i = 0; i < list.length; i++) {
            if (list[i].tagName === 'STYLE') processStyle(list[i]);
            else processLink(list[i]);
        }
    }

    function contentSize(el) {
        var cs = getComputedStyle(el);
        var w = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
        var h = el.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
        return { w: Math.max(0, w), h: Math.max(0, h) };
    }

    function evaluate(el, names) {
        var size = contentSize(el), ids = [], i;
        for (i = 0; i < queries.length; i++) {
            var q = queries[i];
            if (q.name && names.indexOf(q.name) === -1) continue;
            if (q.test(size.w, size.h)) ids.push(q.id);
        }
        var v = ids.join(' ');
        if ((el.getAttribute(ATTR) || '') !== v) {
            if (v) el.setAttribute(ATTR, v);
            else el.removeAttribute(ATTR);
        }
    }

    function scan() {
        if (!queries.length) return;
        var map = [], sel;
        for (sel in containerDefs) {
            var els;
            try { els = document.querySelectorAll(sel); } catch (e) { continue; }
            for (var i = 0; i < els.length; i++) {
                var el = els[i], found = null;
                for (var j = 0; j < map.length; j++) if (map[j].el === el) { found = map[j]; break; }
                if (!found) map.push(found = { el: el, names: [] });
                found.names = found.names.concat(containerDefs[sel].names);
            }
        }
        map.forEach(function (c) {
            c.el.__pfCqNames = c.names;
            evaluate(c.el, c.names);
            if (ro && observed && !observed.get(c.el)) {
                observed.set(c.el, true);
                ro.observe(c.el);
            }
        });
    }

    var scanTimer = null;
    function scheduleScan() {
        if (scanTimer) return;
        scanTimer = setTimeout(function () {
            scanTimer = null;
            scan();
        }, 50);
    }

    if (window.ResizeObserver) {
        ro = new ResizeObserver(function (entries) {
            for (var i = 0; i < entries.length; i++) {
                var el = entries[i].target;
                evaluate(el, el.__pfCqNames || []);
            }
        });
    }

    function onMutations(mutations) {
        var dirty = false, m, n;
        for (m = 0; m < mutations.length; m++) {
            var mu = mutations[m];
            if (mu.type === 'childList') {
                for (n = 0; n < mu.addedNodes.length; n++) {
                    var node = mu.addedNodes[n];
                    if (node.nodeType !== 1) continue;
                    processTree(node);
                    dirty = true;
                }
            } else if (mu.type === 'attributes' && mu.target.tagName === 'LINK') {
                processLink(mu.target);
            }
        }
        if (dirty) scheduleScan();
    }

    processTree(document);
    scheduleScan();
    if (window.__pfRegisterMutationListener) {
        window.__pfRegisterMutationListener(onMutations);
    } else if (window.MutationObserver) {
        new MutationObserver(onMutations).observe(document, {
            childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'rel']
        });
    }
    window.addEventListener('resize', scheduleScan);
})();

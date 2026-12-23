(function () {
  'use strict';

  var footerHeight = 36;
  var cardGap = 8;
  var resizeFrame = 0;
  var touchPointer = null;
  var pendingTouchClick = null;
  var observer = null;
  var observed = new WeakSet();
  var coverSources = new WeakMap();
  var lastWheelAction = new WeakMap();

  function featurePanels() {
    return Array.prototype.slice.call(document.querySelectorAll('.home-page .playing, .home-page .watching'));
  }

  function panelKey(panel) {
    return 'dd-currently-expanded:' + (panel.classList.contains('watching') ? 'watching' : 'playing');
  }

  function readSelection(panel) {
    try { return sessionStorage.getItem(panelKey(panel)); } catch (_) { return null; }
  }

  function writeSelection(panel, id) {
    try { sessionStorage.setItem(panelKey(panel), id); } catch (_) {}
  }

  function carouselKey(panel) {
    return 'dd-currently-carousel:' + (panel.classList.contains('watching') ? 'watching' : 'playing');
  }

  function readCarouselIndex(panel) {
    try {
      var value = sessionStorage.getItem(carouselKey(panel));
      if (value === null) return null;
      var index = Number(value);
      return Number.isInteger(index) && index >= 0 ? index : null;
    } catch (_) { return null; }
  }

  function writeCarouselIndex(panel, index) {
    try { sessionStorage.setItem(carouselKey(panel), String(index)); } catch (_) {}
  }

  function cardsIn(panel) {
    return Array.prototype.slice.call(panel.querySelectorAll('.home-expandable-feature'));
  }

  function ensureCarouselControls(panel) {
    var body = panel.querySelector('.section-body');
    if (!body) return null;
    var previous = panel.querySelector('.home-feature-carousel-control.is-previous');
    var next = panel.querySelector('.home-feature-carousel-control.is-next');
    if (!previous) {
      previous = document.createElement('button');
      previous.type = 'button';
      previous.className = 'home-feature-carousel-control is-previous';
      previous.setAttribute('aria-label', 'Show previous currently featured entries');
      previous.textContent = '‹';
      panel.appendChild(previous);
    }
    if (!next) {
      next = document.createElement('button');
      next.type = 'button';
      next.className = 'home-feature-carousel-control is-next';
      next.setAttribute('aria-label', 'Show next currently featured entries');
      next.textContent = '›';
      panel.appendChild(next);
    }
    return { body: body, previous: previous, next: next };
  }

  function carouselControlsFor(panel) {
    if (panel.classList.contains('watching')) {
      panel.querySelectorAll('.home-feature-carousel-control').forEach(function (button) { button.remove(); });
      return null;
    }
    return ensureCarouselControls(panel);
  }

  function startingIndex(panel, cards) {
    var maximum = Math.max(0, cards.length - 2);
    var stored = readCarouselIndex(panel);
    var index = stored;
    if (index === null) {
      var selectedId = readSelection(panel);
      var selectedIndex = cards.findIndex(function (card) {
        return (card.getAttribute('data-home-feature-id') || card.getAttribute('data-open-entry')) === selectedId;
      });
      index = selectedIndex >= 0 ? Math.min(selectedIndex, maximum) : 0;
    }
    index = Math.max(0, Math.min(maximum, index));
    writeCarouselIndex(panel, index);
    return index;
  }

  function updateCarousel(panel, startIndex) {
    var cards = cardsIn(panel);
    var body = panel.querySelector('.section-body');
    if (!body) return;
    if (!cards.length) {
      body.style.removeProperty('overflow');
      body.style.removeProperty('justify-content');
      body.style.removeProperty('position');
      panel.querySelectorAll('.home-feature-carousel-control').forEach(function (button) { button.remove(); });
      return;
    }
    var controls = carouselControlsFor(panel);
    var maximum = Math.max(0, cards.length - 2);
    startIndex = Math.max(0, Math.min(maximum, Number(startIndex) || 0));
    writeCarouselIndex(panel, startIndex);
    body.style.position = 'relative';
    body.style.overflow = 'hidden';
    body.style.justifyContent = cards.length === 1 ? 'center' : 'flex-start';
    panel.classList.add('has-home-feature-carousel');
    var controlTop = Math.max(14, body.offsetTop + (body.clientHeight - 28) / 2);
    panel.style.setProperty('--home-feature-carousel-controls-top', controlTop.toFixed(2) + 'px');

    var collapsedWidth = parseFloat(getComputedStyle(body).getPropertyValue('--home-feature-collapsed-width')) || 128;
    var gap = parseFloat(getComputedStyle(body).columnGap) || cardGap;
    var offset = startIndex * (collapsedWidth + gap);
    cards.forEach(function (card, index) {
      var visible = cards.length <= 2 || (index >= startIndex && index <= startIndex + 1);
      card.style.setProperty('transform', 'translate3d(-' + offset.toFixed(2) + 'px, 0, 0)', 'important');
      card.setAttribute('aria-hidden', visible ? 'false' : 'true');
      card.inert = !visible;
    });
    if (controls) {
      var hasMore = cards.length > 2;
      controls.previous.hidden = !hasMore;
      controls.next.hidden = !hasMore;
      controls.previous.disabled = startIndex <= 0;
      controls.next.disabled = startIndex >= maximum;
      controls.previous.setAttribute('aria-hidden', hasMore ? 'false' : 'true');
      controls.next.setAttribute('aria-hidden', hasMore ? 'false' : 'true');
    }
  }

  function moveCarousel(panel, direction, focusCard) {
    var cards = cardsIn(panel);
    if (cards.length <= 2) return;
    var current = startingIndex(panel, cards);
    var maximum = Math.max(0, cards.length - 2);
    var next = Math.max(0, Math.min(maximum, current + direction));
    if (next === current) return;
    writeCarouselIndex(panel, next);
    selectCard(panel, cards[next], false);
    updateCarousel(panel, next);
    if (focusCard && cards[focusCard.index]) cards[focusCard.index].focus({ preventScroll: true });
  }

  document.addEventListener('wheel', function (event) {
    var panel = event.target && event.target.closest && event.target.closest('.home-page .playing, .home-page .watching');
    if (!panel) return;

    // Own wheel input even at the carousel boundaries so Home paging never receives it.
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();

    var deltaY = Number(event.deltaY) || 0;
    if (!deltaY || Math.abs(deltaY) < Math.abs(Number(event.deltaX) || 0)) return;
    var now = performance.now();
    if (now < (lastWheelAction.get(panel) || 0)) return;
    lastWheelAction.set(panel, now + 360);
    moveCarousel(panel, deltaY > 0 ? 1 : -1);
  }, { capture: true, passive: false });
  function revealFocusedCard(panel, card) {
    var cards = cardsIn(panel);
    var index = cards.indexOf(card);
    if (index < 0 || cards.length <= 2) return;
    var start = startingIndex(panel, cards);
    var nextStart = start;
    if (index < start) nextStart = index;
    else if (index > start + 1) nextStart = index - 1;
    var maximum = Math.max(0, cards.length - 2);
    nextStart = Math.max(0, Math.min(maximum, nextStart));
    if (nextStart !== start) {
      writeCarouselIndex(panel, nextStart);
      updateCarousel(panel, nextStart);
    }
  }

  function syncArtwork(card, expanded) {
    var image = card && card.querySelector('.home-feature-art > img.home-feature-image');
    if (!image) return;
    var declaredCover = image.getAttribute('data-cover-src');
    if (declaredCover === null && !coverSources.has(image)) coverSources.set(image, image.getAttribute('src') || '');
    var coverSource = declaredCover === null ? (coverSources.get(image) || '') : declaredCover;
    var featureSource = image.getAttribute('data-home-feature-src') || '';
    var useFeature = !!(expanded && featureSource);
    var source = useFeature ? featureSource : (coverSource || featureSource);
    if (source && image.getAttribute('src') !== source) image.setAttribute('src', source);
    var title = card.querySelector('.media-info > strong');
    image.alt = (title && title.textContent.trim() ? title.textContent.trim() + ' ' : '') + (useFeature ? 'Home feature' : 'Cover');
  }

  function selectCard(panel, card, touchSelected) {
    var id = card && (card.getAttribute('data-home-feature-id') || card.getAttribute('data-open-entry'));
    if (!id) return;
    writeSelection(panel, id);
    cardsIn(panel).forEach(function (item) {
      var selected = item === card;
      item.classList.toggle('is-expanded', selected);
      item.classList.toggle('is-collapsed', !selected);
      item.classList.toggle('is-touch-selected', selected && !!touchSelected);
      item.setAttribute('aria-expanded', selected ? 'true' : 'false');
      syncArtwork(item, selected);
    });
  }

  function syncSelection(panel, startIndex) {
    var cards = cardsIn(panel);
    if (!cards.length) return;
    var saved = readSelection(panel);
    var savedCard = cards.find(function (card) {
      return (card.getAttribute('data-home-feature-id') || card.getAttribute('data-open-entry')) === saved;
    });
    var savedIndex = cards.indexOf(savedCard);
    var chosen = savedIndex >= startIndex && savedIndex <= startIndex + 1 ? savedCard : null;
    chosen = chosen || cards.find(function (card, index) { return index >= startIndex && index <= startIndex + 1 && card.classList.contains('is-expanded'); }) || cards[startIndex] || cards[0];
    selectCard(panel, chosen, chosen.classList.contains('is-touch-selected'));
  }

  function padding(element) {
    var style = getComputedStyle(element);
    return {
      left: parseFloat(style.paddingLeft) || 0,
      right: parseFloat(style.paddingRight) || 0,
      top: parseFloat(style.paddingTop) || 0,
      bottom: parseFloat(style.paddingBottom) || 0
    };
  }

  function widthsFor(height, count) {
    var expandedArtHeight = Math.max(0, height - footerHeight - 2);
    var collapsedArtHeight = Math.max(0, height - 2);
    var expanded = Math.max(92, expandedArtHeight * 16 / 9 + 2);
    var collapsed = Math.max(62, collapsedArtHeight * 2 / 3 + 2);
    var cards = count ? expanded + Math.max(0, count - 1) * (collapsed + cardGap) : 0;
    return { expanded: expanded, collapsed: collapsed, expandedArtHeight: expandedArtHeight, collapsedArtHeight: collapsedArtHeight, cards: cards };
  }

  function fitHeight(maxHeight, count, availableWidth) {
    var low = 88;
    var high = Math.max(low, maxHeight);
    for (var i = 0; i < 24; i++) {
      var middle = (low + high) / 2;
      if (widthsFor(middle, count).cards <= availableWidth) low = middle;
      else high = middle;
    }
    return Math.min(maxHeight, low);
  }

  function setBodyCardProperties(body, height, widths) {
    body.style.setProperty('--home-feature-card-height', height.toFixed(2) + 'px');
    body.style.setProperty('--home-feature-expanded-width', widths.expanded.toFixed(2) + 'px');
    body.style.setProperty('--home-feature-collapsed-width', widths.collapsed.toFixed(2) + 'px');
    body.style.setProperty('--home-feature-expanded-art-height', widths.expandedArtHeight.toFixed(2) + 'px');
    body.style.setProperty('--home-feature-collapsed-art-height', widths.collapsedArtHeight.toFixed(2) + 'px');
    body.style.setProperty('--home-feature-footer-height', footerHeight + 'px');
  }

  function clearPanelSizing(panel) {
    var body = panel.querySelector('.section-body');
    panel.style.removeProperty('width');
    if (!body) return;
    body.style.removeProperty('height');
    body.style.removeProperty('min-height');
    body.style.removeProperty('--home-feature-card-height');
    body.style.removeProperty('--home-feature-expanded-width');
    body.style.removeProperty('--home-feature-collapsed-width');
    body.style.removeProperty('--home-feature-expanded-art-height');
    body.style.removeProperty('--home-feature-collapsed-art-height');
    body.style.removeProperty('--home-feature-footer-height');
  }

  function sizeConceptB(columns, panels) {
    var bodies = panels.map(function (panel) { return panel.querySelector('.section-body'); });
    if (bodies.some(function (body) { return !body || !body.clientWidth || !body.clientHeight; })) return;
    var bodyInsets = bodies.map(padding);
    var maxHeight = Math.min.apply(null, bodies.map(function (body, index) {
      return Math.max(88, body.clientHeight - bodyInsets[index].top - bodyInsets[index].bottom);
    }));
    var columnStyle = getComputedStyle(columns);
    var columnGap = parseFloat(columnStyle.columnGap) || 12;
    var minLeftWidth = Math.min(460, Math.max(350, columns.clientWidth * 0.34));
    var maxFeatureWidth = Math.max(250, columns.clientWidth - columnGap - minLeftWidth);
    // Keep the original two-card footprint; additional entries move through a carousel.
    var referenceCount = 2;
    var height = fitHeight(maxHeight, referenceCount, maxFeatureWidth - 18);
    var commonWidths = widthsFor(height, referenceCount);
    var columnWidth = commonWidths.cards + 18;
    panels.forEach(function (panel) {
      var body = panel.querySelector('.section-body');
      setBodyCardProperties(body, height, commonWidths);
      panel.style.removeProperty('width');
    });
    var rightColumn = columns.querySelector('.concept-b-right-column');
    if (rightColumn) rightColumn.style.alignItems = 'stretch';
    columns.style.gridTemplateColumns = 'minmax(0, 1fr) ' + columnWidth.toFixed(2) + 'px';
  }

  function sizeResponsivePanels(panels) {
    var maxCardHeight = window.matchMedia('(max-width: 650px)').matches ? 205 : 222;
    panels.forEach(function (panel) {
      var body = panel.querySelector('.section-body');
      if (!body || !body.clientWidth) return;
      panel.style.removeProperty('width');
      var inset = padding(body);
      var referenceCount = 2;
      var available = Math.max(120, body.clientWidth - inset.left - inset.right);
      var height = fitHeight(maxCardHeight, referenceCount, available);
      setBodyCardProperties(body, height, widthsFor(height, referenceCount));
      body.style.minHeight = '0';
      body.style.height = (height + inset.top + inset.bottom).toFixed(2) + 'px';
    });
  }

  function layout() {
    resizeFrame = 0;
    var panels = featurePanels();
    if (!panels.length) return;
    var panelStarts = new Map();
    panels.forEach(function (panel) {
      var cards = cardsIn(panel);
      if (!cards.length) {
        updateCarousel(panel, 0);
        return;
      }
      var startIndex = startingIndex(panel, cards);
      panelStarts.set(panel, startIndex);
      carouselControlsFor(panel);
      syncSelection(panel, startIndex);
    });
    var columns = document.querySelector('.concept-b-columns');
    var conceptPanels = columns ? panels.filter(function (panel) { return panel.classList.contains('concept-b-panel'); }) : [];
    if (columns && conceptPanels.length === 2) sizeConceptB(columns, conceptPanels);
    else sizeResponsivePanels(panels);
    panels.forEach(function (panel) {
      if (panelStarts.has(panel)) updateCarousel(panel, panelStarts.get(panel));
    });
    if (observer) panels.forEach(function (panel) {
      var body = panel.querySelector('.section-body');
      if (body && !observed.has(body)) { observed.add(body); observer.observe(body); }
    });
    window.dashboardDesignMode && window.dashboardDesignMode.refreshCurrentlyLayout && window.dashboardDesignMode.refreshCurrentlyLayout();
  }

  function schedule() {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(layout);
  }

  document.addEventListener('pointerover', function (event) {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    var card = event.target.closest && event.target.closest('.home-expandable-feature');
    if (!card || (event.relatedTarget && card.contains(event.relatedTarget))) return;
    var panel = card.closest('.playing, .watching');
    if (panel) selectCard(panel, card, false);
  });

  document.addEventListener('focusin', function (event) {
    var card = event.target.closest && event.target.closest('.home-expandable-feature');
    var panel = card && card.closest('.playing, .watching');
    if (panel) {
      revealFocusedCard(panel, card);
      selectCard(panel, card, false);
      updateCarousel(panel, startingIndex(panel, cardsIn(panel)));
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    var card = event.target.closest && event.target.closest('.home-expandable-feature');
    var panel = card && card.closest('.playing, .watching');
    if (!panel) return;
    var cards = cardsIn(panel);
    var index = cards.indexOf(card);
    var targetIndex = index + (event.key === 'ArrowRight' ? 1 : -1);
    var next = cards[targetIndex];
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    var startIndex = startingIndex(panel, cards);
    if (targetIndex < startIndex || targetIndex > startIndex + 1) {
      var nextStart = targetIndex < startIndex ? targetIndex : startIndex + 1;
      nextStart = Math.max(0, Math.min(Math.max(0, cards.length - 2), nextStart));
      writeCarouselIndex(panel, nextStart);
      updateCarousel(panel, nextStart);
    }
    selectCard(panel, next, false);
    next.focus({ preventScroll: true });
  }, true);

  document.addEventListener('click', function (event) {
    var control = event.target.closest && event.target.closest('.home-feature-carousel-control');
    if (!control) return;
    var panel = control.closest('.playing, .watching');
    if (!panel || control.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    moveCarousel(panel, control.classList.contains('is-next') ? 1 : -1);
  }, true);

  document.addEventListener('pointerdown', function (event) {
    if (event.pointerType !== 'touch') return;
    var card = event.target.closest && event.target.closest('.home-expandable-feature');
    touchPointer = card ? { card: card, x: event.clientX, y: event.clientY, moved: false } : null;
  }, true);

  document.addEventListener('pointermove', function (event) {
    if (!touchPointer || event.pointerType !== 'touch') return;
    if (Math.abs(event.clientX - touchPointer.x) > 12 || Math.abs(event.clientY - touchPointer.y) > 12) touchPointer.moved = true;
  }, true);

  document.addEventListener('pointerup', function (event) {
    if (!touchPointer || event.pointerType !== 'touch') return;
    var card = touchPointer.card;
    var moved = touchPointer.moved;
    var panel = card && card.closest('.playing, .watching');
    var selectedOnPointerUp = !!(!moved && panel && !card.classList.contains('is-expanded'));
    if (selectedOnPointerUp) selectCard(panel, card, true);
    pendingTouchClick = { card: card, moved: moved, selectedOnPointerUp: selectedOnPointerUp, time: Date.now() };
    window.setTimeout(function () {
      if (pendingTouchClick && Date.now() - pendingTouchClick.time > 900) pendingTouchClick = null;
    }, 950);
    touchPointer = null;
  }, true);

  document.addEventListener('pointercancel', function () { touchPointer = null; pendingTouchClick = null; }, true);

  document.addEventListener('click', function (event) {
    var tap = pendingTouchClick;
    if (!tap || Date.now() - tap.time > 900) return;
    var card = event.target.closest && event.target.closest('.home-expandable-feature');
    if (!card || card !== tap.card) { pendingTouchClick = null; return; }
    pendingTouchClick = null;
    if (tap.moved) return;
    var panel = card.closest('.playing, .watching');
    if (tap.selectedOnPointerUp && panel && card.classList.contains('is-expanded')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (panel && !card.classList.contains('is-expanded')) {
      selectCard(panel, card, true);
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (panel && !card.classList.contains('is-touch-selected')) {
      card.classList.add('is-touch-selected');
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (card.classList.contains('is-touch-selected')) {
      card.classList.remove('is-touch-selected');
    }
  }, true);

  var root = document.querySelector('#view') || document.body;
  new MutationObserver(schedule).observe(root, { childList: true, subtree: true });
  window.addEventListener('resize', schedule, { passive: true });
  if (window.ResizeObserver) {
    observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
  }
  schedule();
}());

(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const video = document.querySelector('.landscape video');
  const control = document.querySelector('.motion-control');

  function setupVideo() {
    let visible = false;
    let paused = false;
    let failed = false;
    const label = () => {
      const action = paused ? 'Play background motion' : 'Pause background motion';
      control.setAttribute('aria-label', action);
      control.title = action;
      control.classList.toggle('paused', paused);
    };
    const update = () => {
      control.hidden = reduced.matches || failed;
      if (control.hidden || !visible || paused || document.hidden) {
        video.pause();
        return;
      }
      if (!video.src) video.src = '/assets/veil.mp4';
      video.play().catch((error) => {
        if (error.name === 'AbortError') return;
        paused = true;
        label();
      });
    };
    video.addEventListener('error', () => {
      failed = true;
      control.hidden = true;
    });
    control.addEventListener('click', () => {
      paused = !paused;
      label();
      update();
    });
    label();
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    }).observe(video);
    document.addEventListener('visibilitychange', update);
    reduced.addEventListener('change', update);
  }

  // The scene is opaque, so brightness locates the ink against the dark sky.
  function stamp(scene, image) {
    const w = Math.min(1620, scene.clientWidth);
    if (!w || reduced.matches || document.hidden) return;
    const scale = w / scene.clientWidth;
    const h = Math.round(scene.clientHeight * scale);
    const source = document.createElement('canvas');
    const canvas = document.createElement('canvas');
    canvas.width = source.width = w;
    canvas.height = source.height = h;
    const ink = source.getContext('2d');
    const ctx = canvas.getContext('2d');
    if (!ink || !ctx) return;
    ink.drawImage(image, image.offsetLeft * scale, image.offsetTop * scale, image.clientWidth * scale, image.clientHeight * scale);
    const pixels = ink.getImageData(0, 0, w, h).data;
    const spread = Math.min(60, w * 0.095);
    const cells = Array.from({ length: w + Math.ceil(spread) }, () => []);
    const flakes = [];
    for (let x = 0; x < w; x += 3) {
      for (let y = 0; y < h; y += 3) {
        const light = pixels[(y * w + x) * 4];
        if (light < 18) continue;
        const at = Math.floor(x + Math.random() ** 1.6 * spread);
        cells[at].push(x, y);
        if (Math.random() >= (light > 160 ? 0.105 : 0.045)) continue;
        const angle = Math.random() * 1.9 - 1.25;
        const distance = 12 + Math.random() ** 1.4 * spread * 1.75;
        const tone = 190 + Math.floor(Math.random() * 55);
        flakes.push({
          x,
          y,
          at,
          dx: Math.cos(angle) * distance,
          dy: Math.sin(angle) * distance,
          angle,
          spin: Math.random() * 6 - 3,
          length: 3 + Math.random() * 5,
          width: 1.2 + Math.random() * 1.4,
          color: `rgb(${tone} ${tone - 6} ${tone - 20})`,
        });
      }
    }
    const print = source.cloneNode();
    const paper = print.getContext('2d');
    if (!paper) return;
    scene.append(canvas);
    const start = performance.now();
    const width = scene.clientWidth;
    let column = 0;
    function paint(now) {
      const t = Math.min(1, Math.max(0, (now - start) / (w < 720 ? 1550 : 2600)));
      if (t >= 1 || reduced.matches || width !== scene.clientWidth || document.hidden) {
        canvas.remove();
        return;
      }
      const front = (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2) * cells.length;
      while (column < front) {
        const points = cells[column++];
        for (let i = 0; i < points.length; i += 2) {
          const x = points[i],
            y = points[i + 1];
          paper.drawImage(source, x, y, 3, 3, x, y, 3, 3);
        }
      }
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(print, 0, 0);
      for (const flake of flakes) {
        const flight = (flake.at - front) / (spread * 2);
        if (flight <= 0 || flight >= 1) continue;
        const remaining = flight * flight * (3 - 2 * flight);
        ctx.save();
        ctx.translate(flake.x + remaining * flake.dx, flake.y + remaining * flake.dy);
        ctx.rotate(flake.angle + remaining * flake.spin);
        ctx.fillStyle = flake.color;
        ctx.globalAlpha = 1 - remaining;
        ctx.fillRect(0, 0, flake.length, flake.width);
        ctx.restore();
      }
      requestAnimationFrame(paint);
    }
    requestAnimationFrame(paint);
  }

  if (!('IntersectionObserver' in window)) return;
  if (video && control && !navigator.connection?.saveData && video.canPlayType('video/mp4')) setupVideo();
  const scene = document.querySelector('.engraving');
  if (scene && !reduced.matches) {
    const image = scene.querySelector('img');
    scene.classList.add('waiting');
    const observer = new IntersectionObserver(async ([entry]) => {
      if (!entry.isIntersecting && !reduced.matches) return;
      observer.disconnect();
      try {
        await image.decode();
        stamp(scene, image);
      } catch {
        // The image remains the fallback if the browser blocks canvas access.
      } finally {
        scene.classList.remove('waiting');
      }
    });
    observer.observe(scene);
  }
  const grid = document.querySelector('.rules');
  if (grid && !reduced.matches) {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      grid.classList.add('reveal');
      observer.disconnect();
    });
    observer.observe(grid);
  }
})();

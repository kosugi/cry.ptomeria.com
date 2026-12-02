(() => {
  const canvas = document.getElementById('headspin');
  const fallback = document.getElementById('headspin-fallback');
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
  });
  if (!gl) return;

  const vertexSource = `#version 300 es
    void main() {
      // One oversized triangle covers the canvas without a diagonal seam.
      const vec2 vertices[3] = vec2[3](
        vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0)
      );
      gl_Position = vec4(vertices[gl_VertexID], 0.0, 1.0);
    }
  `;

  const fragmentSource = `#version 300 es
    precision highp float;

    uniform float resolution;
    uniform vec2 rotation;
    out vec4 pixel;

    const float FAR = 1000.0;
    const float FLOOR_Y = -1.0;
    const vec3 INK = vec3(0.20, 0.13, 0.07);
    const vec3 LIGHT = normalize(vec3(0.36, 1.0, 0.40));
    const int BODY = 0;
    const int ARM = 1;
    const int LEG = 2;
    const int HAND = 3;
    const int SHOE = 4;

    const vec3 SHOULDER = vec3(0.92, 0.0, 0.0);
    const vec3 HIP = vec3(0.43, 0.81, 0.0);
    const vec3 HAND_CENTER = vec3(1.57, 0.0, 0.0);
    const vec3 SHOE_CENTER = vec3(0.98, 1.39, 0.0);
    const float LIMB_RADIUS = 0.102;
    const float HAND_RADIUS = 0.18;
    const vec3 SHOE_RADII = vec3(0.23, 0.17, 0.18);

    struct Hit {
      float distance;
      int part;
    };

    vec3 toLocal(vec3 p) {
      return vec3(rotation.x * p.x - rotation.y * p.z, p.y,
                  rotation.y * p.x + rotation.x * p.z);
    }

    // The ray parameter stays the same when both the origin and direction are scaled.
    float ballHit(vec3 origin, vec3 direction, float radius) {
      float a = dot(direction, direction);
      float b = dot(origin, direction);
      float c = dot(origin, origin) - radius * radius;
      float discriminant = b * b - a * c;
      if (discriminant < 0.0) return FAR;
      float root = sqrt(discriminant);
      float entry = (-b - root) / a;
      float exitDistance = (-b + root) / a;
      return entry > 0.0 ? entry : (exitDistance > 0.0 ? exitDistance : FAR);
    }

    float tubeHit(vec3 origin, vec3 direction, float start, float slope, float span) {
      float a = dot(direction, direction);
      if (a < 0.000001) return FAR;
      float b = dot(origin, direction);
      float c = dot(origin, origin) - LIMB_RADIUS * LIMB_RADIUS;
      float discriminant = b * b - a * c;
      if (discriminant < 0.0) return FAR;
      float root = sqrt(discriminant);
      float entry = (-b - root) / a;
      float exitDistance = (-b + root) / a;
      float entryAxis = start + entry * slope;
      float exitAxis = start + exitDistance * slope;
      if (entry > 0.0 && entryAxis >= 0.0 && entryAxis <= span) return entry;
      if (exitDistance > 0.0 && exitAxis >= 0.0 && exitAxis <= span) return exitDistance;
      return FAR;
    }

    float capsuleHit(vec3 origin, vec3 direction, vec3 start, vec3 end) {
      vec3 segment = end - start;
      float span = length(segment);
      vec3 axis = segment / span;
      vec3 offset = origin - start;
      float along = dot(offset, axis);
      float slope = dot(direction, axis);
      float tube = tubeHit(offset - along * axis, direction - slope * axis,
                           along, slope, span);
      float startCap = ballHit(offset, direction, LIMB_RADIUS);
      // The larger hand or shoe completely encloses the far cap.
      return min(tube, startCap);
    }

    void consider(inout Hit hit, float distance, int part) {
      if (distance < hit.distance) hit = Hit(distance, part);
    }

    Hit trace(vec3 origin, vec3 direction) {
      Hit hit = Hit(ballHit(origin, direction, 1.0), BODY);
      for (int side = -1; side <= 1; side += 2) {
        vec3 mirror = vec3(float(side), 1.0, 1.0);
        vec3 o = origin * mirror;
        vec3 d = direction * mirror;
        consider(hit, capsuleHit(o, d, SHOULDER, HAND_CENTER), ARM);
        consider(hit, capsuleHit(o, d, HIP, SHOE_CENTER), LEG);
        consider(hit, ballHit(o - HAND_CENTER, d, HAND_RADIUS), HAND);
        consider(hit, ballHit((o - SHOE_CENTER) / SHOE_RADII, d / SHOE_RADII, 1.0), SHOE);
      }
      return hit;
    }

    vec3 capsuleNormal(vec3 p, vec3 start, vec3 end) {
      vec3 axis = end - start;
      float along = clamp(dot(p - start, axis) / dot(axis, axis), 0.0, 1.0);
      return normalize(p - start - along * axis);
    }

    vec3 surfaceNormal(vec3 p, int part) {
      if (part == BODY) return normalize(p);
      vec3 mirror = vec3(sign(p.x), 1.0, 1.0);
      vec3 q = p * mirror;
      if (part == ARM) return mirror * capsuleNormal(q, SHOULDER, HAND_CENTER);
      if (part == LEG) return mirror * capsuleNormal(q, HIP, SHOE_CENTER);
      if (part == HAND) return mirror * normalize(q - HAND_CENTER);
      return mirror * normalize((q - SHOE_CENTER) / (SHOE_RADII * SHOE_RADII));
    }

    float faceInk(vec3 p) {
      if (p.z <= 0.0) return 0.0;

      // x and y chart the front hemisphere. The ray supplies their true position
      // on the sphere, including where each feature disappears behind its rim.
      vec2 eye = vec2(abs(p.x) - 0.34, p.y + 0.32);
      float eyeDistance = length(eye) - 0.095;

      const float smileRadius = 0.68;
      const float smileAngle = 0.81;
      const vec2 smileEnd = smileRadius * vec2(sin(smileAngle), cos(smileAngle));
      vec2 curve = vec2(abs(p.x), p.y + 0.15);
      float smileDistance = curve.x * smileEnd.y <= curve.y * smileEnd.x
        ? abs(length(curve) - smileRadius)
        : length(curve - smileEnd);
      return 1.0 - smoothstep(-0.008, 0.008, min(eyeDistance, smileDistance - 0.048));
    }

    vec3 shade(vec3 p, vec3 view, vec3 light, int part) {
      vec3 normal = surfaceNormal(p, part);
      float diffuse = max(dot(normal, light), 0.0);
      if (part == ARM || part == LEG) return INK * (0.76 + 0.33 * diffuse);

      bool body = part == BODY;
      vec3 color = body
        ? mix(vec3(0.94, 0.78, 0.08), vec3(1.0, 0.98, 0.22), diffuse)
        : mix(vec3(0.85, 0.81, 0.59), vec3(1.0, 0.99, 0.84), diffuse);
      float highlight = pow(max(dot(normal, normalize(view + light)), 0.0), 24.0);
      color = mix(color, vec3(1.0, 1.0, 0.88), highlight * 0.64);

      float facing = dot(normal, view);
      float edge = body ? 0.23 : 0.55;
      float outline = 1.0 - smoothstep(edge - 0.035, edge + 0.035, facing);
      float ink = body ? max(outline, faceInk(p)) : outline;
      return mix(color, INK, ink);
    }

    float blocked(vec3 point, vec3 light) {
      return trace(point, light).distance < FAR ? 1.0 : 0.0;
    }

    float shadow(vec3 point, vec3 light) {
      // Sample a small area around the light for a softer edge away from contact.
      vec3 u = toLocal(vec3(0.031, 0.0, 0.012));
      vec3 v = toLocal(vec3(-0.012, 0.0, 0.031));
      point.y += 0.0001;
      return (2.0 * blocked(point, light) +
              blocked(point, light + u) + blocked(point, light - u) +
              blocked(point, light + v) + blocked(point, light - v)) / 6.0;
    }

    void main() {
      // An orthographic camera is tilted down so the ground plane is visible.
      const vec3 view = normalize(vec3(0.0, 0.26, 1.0));
      const vec3 up = vec3(0.0, view.z, -view.y);
      vec2 screen = (2.0 * gl_FragCoord.xy / resolution - 1.0) * (400.0 / 180.0);
      vec3 origin = 6.0 * view + screen.x * vec3(1.0, 0.0, 0.0) + screen.y * up;
      float floorDistance = (origin.y - FLOOR_Y) / view.y;
      vec3 localOrigin = toLocal(origin);
      vec3 localView = toLocal(view);
      vec3 localLight = toLocal(LIGHT);
      Hit hit = trace(localOrigin, -localView);
      vec3 color = vec3(1.0);

      if (hit.distance < floorDistance) {
        color = shade(localOrigin - hit.distance * localView, localView, localLight, hit.part);
      } else {
        vec3 floorPoint = localOrigin - floorDistance * localView;
        // All projected shadows fit inside this radius, including the penumbra.
        const float shadowRadius = 2.75;
        if (dot(floorPoint.xz, floorPoint.xz) < shadowRadius * shadowRadius) {
          color -= 0.26 * shadow(floorPoint, localLight);
        }
      }
      pixel = vec4(color, 1.0);
    }
  `;

  function compileShader(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  let program;
  try {
    const vertex = compileShader(gl.VERTEX_SHADER, vertexSource);
    const fragment = compileShader(gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program));
    }
  } catch (error) {
    console.error('Unable to initialize the headspin renderer', error);
    return;
  }

  gl.useProgram(program);
  const resolution = gl.getUniformLocation(program, 'resolution');
  const rotation = gl.getUniformLocation(program, 'rotation');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const start = performance.now();
  const turnMs = 2160;
  let frame = 0;

  function draw(now) {
    const size = Math.round(canvas.clientWidth * Math.min(2, Math.max(1.5, devicePixelRatio)));
    if (!size) return;
    if (canvas.width !== size) {
      canvas.width = canvas.height = size;
    }

    const angle = motion.matches ? 0 : -2 * Math.PI * ((now - start) % turnMs) / turnMs;
    gl.viewport(0, 0, size, size);
    gl.uniform1f(resolution, size);
    gl.uniform2f(rotation, Math.cos(angle), Math.sin(angle));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!motion.matches) frame = requestAnimationFrame(draw);
  }

  function redraw() {
    cancelAnimationFrame(frame);
    draw(performance.now());
  }

  canvas.addEventListener('webglcontextlost', () => {
    cancelAnimationFrame(frame);
    motion.removeEventListener('change', redraw);
    window.removeEventListener('resize', redraw);
    canvas.hidden = true;
    fallback.hidden = false;
  });

  canvas.hidden = false;
  fallback.hidden = true;
  motion.addEventListener('change', redraw);
  window.addEventListener('resize', redraw);
  draw(start);
})();

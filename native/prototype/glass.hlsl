// NOVA's glass. It bends what is behind it near its edges, as a thick piece of glass
// does, blurs it a little, and keeps it dark or light enough for the text on top.
cbuffer Params : register(b0) {
  float2 size;      // of the picture, in pixels; the shapes have a margin for their shadow
  float scale;      // pixels per point
  float count;      // of shapes
  float2 uvOffset;  // from the picture to the captured page
  float2 uvScale;
  float2 blurStep;
  float dark;       // 0 over light pages, 1 over dark ones, and between while it changes
  float live;       // 0 for the simple version, without the page
  float4 shapes[4]; // centre and half size; their ends are round
};
Texture2D page : register(t0);
Texture2D blurred : register(t1);
SamplerState linearClamp : register(s0);

struct V { float4 pos : SV_Position; float2 uv : TEXCOORD; };

V Fullscreen(uint id : SV_VertexID) {
  V o;
  o.uv = float2((id << 1) & 2, id & 2);
  o.pos = float4(o.uv * float2(2, -2) + float2(-1, 1), 0, 1);
  return o;
}

float4 Blur(V i) : SV_Target {
  // Nine samples of a Gaussian, read in five.
  float2 at = i.uv * uvScale + uvOffset;
  float4 c = page.Sample(linearClamp, at) * 0.2270270270;
  c += (page.Sample(linearClamp, at + blurStep * 1.3846153846) + page.Sample(linearClamp, at - blurStep * 1.3846153846)) * 0.3162162162;
  c += (page.Sample(linearClamp, at + blurStep * 3.2307692308) + page.Sample(linearClamp, at - blurStep * 3.2307692308)) * 0.0702702703;
  return c;
}

float distanceToOne(float2 p, float4 s) {
  float2 q = abs(p - s.xy) - s.zw + s.w;
  return length(max(q, 0)) + min(max(q.x, q.y), 0) - s.w;
}
float distanceTo(float2 p) {
  float d = 1e6;
  [unroll] for (int i = 0; i < 4; i++) if (i < count) d = min(d, distanceToOne(p, shapes[i]));
  return d;
}
float luma(float3 c) { return dot(c, float3(0.2126, 0.7152, 0.0722)); }

float4 Glass(V i) : SV_Target {
  float2 p = i.uv * size;
  float d = distanceTo(p);
  float shadowAt = distanceTo(p - float2(0, 5 * scale));
  float shadow = 0.30 * exp(-max(shadowAt, 0) / (7 * scale)) * lerp(0.7, 1.25, dark);
  float inside = saturate(0.5 - d);
  if (inside <= 0) return float4(0, 0, 0, shadow * saturate(d));

  float2 e = float2(0.75, 0);
  float2 n = float2(distanceTo(p + e.xy) - distanceTo(p - e.xy), distanceTo(p + e.yx) - distanceTo(p - e.yx));
  n /= max(length(n), 1e-4);

  // The edge is a quarter of a circle; light bends more the steeper it is.
  const float bevel = 15 * scale;
  float depth = saturate(-d / bevel);
  float slope = 1 - sqrt(1 - (1 - depth) * (1 - depth));
  float bend = slope * 34 * scale;
  float3 c;
  if (live > 0.5) {
    float3 sharp, soft;
    [unroll] for (int k = 0; k < 3; k++) {
      // Each colour bends a little differently.
      float2 uv = (p - n * bend * (0.94 + 0.06 * k)) / size;
      sharp[k] = page.Sample(linearClamp, uv * uvScale + uvOffset)[k];
      soft[k] = blurred.Sample(linearClamp, uv)[k];
    }
    c = lerp(soft, sharp, saturate(slope * 4) * 0.85);
    c = lerp(luma(c).xxx, c, 1.35);
  } else {
    c = lerp(0.93, 0.16, dark);
  }

  // Whatever is behind, the text keeps its contrast in the middle, where it is.
  float middle = smoothstep(0.25, 0.85, depth);
  float3 night = lerp(c, float3(0.10, 0.11, 0.13), 0.12 + 0.18 * middle);
  float l = luma(night);
  night *= lerp(1, min(1, 0.36 / max(l, 1e-3)), middle);
  float3 day = lerp(c, 1, 0.10 + 0.25 * middle);
  l = luma(day);
  day = lerp(day, 1, middle * saturate((0.72 - l) / max(1 - l, 1e-3)));
  c = lerp(day, night, dark);

  // Light on the rim, from the upper left, and its reflection opposite.
  float rim = saturate(1 - abs(d + 1.1 * scale) / (1.1 * scale));
  float facing = dot(n, normalize(float2(-0.45, -0.9)));
  c += rim * (0.10 + 0.55 * pow(saturate(facing), 1.5) + 0.28 * pow(saturate(-facing), 2)) * lerp(1, 0.75, dark);
  // Over a white page light does not show; what tells the edge apart there is a thin shade.
  c *= 1 - (1 - dark) * 0.16 * saturate(1 - depth * 3.5) * (1 - rim);
  c += 0.05 * saturate((shapes[0].y - p.y) / shapes[0].w) * middle;
  float alpha = live > 0.5 ? 1 : 0.94;
  c = saturate(c) * alpha;
  return float4(c, alpha) * inside + float4(0, 0, 0, shadow) * (1 - inside);
}

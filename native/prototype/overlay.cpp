// Prototype: the same glass, over a browser that is another program (NOVA's engine, Helium).
// A small window owned by the browser's follows it, and refracts what Windows captures of it.
// It is the only bar there is: the engine hides its own, and if that one comes out, the
// glass goes away. The tabs and the address come from NOVA's extension (bridge.h).
#include "bridge.h"
#include "renderer.h"
#include <winrt/Windows.Data.Json.h>
#include <tlhelp32.h>
#include <windows.graphics.capture.interop.h>

struct Options {
  std::wstring nova, data, stats;
  std::vector<std::wstring> pass; // what goes to NOVA
  DWORD engine = 0;               // a browser that is already open
  bool dark = true, slow = false, everything = false, simple = false;
} options;

namespace json = winrt::Windows::Data::Json;

enum class Part { None, Close, Minimise, Maximise, Back, Forward, Tab, Shut, Reload, New, Menu };

struct Item {
  Part part = Part::None;
  int id = 0;
  D2D1_RECT_F at{}; // in the glass window
  bool operator==(const Item& o) const { return part == o.part && id == o.id; }
};
struct Tab {
  int id = 0;
  bool active = false, loading = false, secure = false;
  std::wstring title, host, url;
};

struct Overlay {
  HWND browser = nullptr, glassWindow = nullptr, inputWindow = nullptr;
  float scale = 1;
  RECT frame{}, region{}; // on the screen; the frame is what is captured
  D2D1_RECT_F slabs[3]{}; // of glass, in the region: window and history, tabs, more
  std::vector<Item> items;
  std::vector<Tab> tabs;
  Bridge bridge;
  bool linked = false;
  HWND field = nullptr, edit = nullptr; // invisible: what is typed is drawn on the glass
  HFONT font = nullptr;
  bool typing = false, fresh = false; // fresh: a new tab is on its way, and then an address
  std::wstring typed;
  DWORD selection = 0;
  bool caret = false;
  bool shown = false, first = true;
  winrt::Windows::System::DispatcherQueueController queue{nullptr};
  wuc::Compositor compositor{nullptr};
  wuc::Desktop::DesktopWindowTarget target{nullptr};
  wuc::ContainerVisual root{nullptr};
  wuc::SpriteVisual glass{nullptr}, label[2]{nullptr, nullptr};
  wuc::CompositionGraphicsDevice drawing{nullptr};
  com_ptr<ID2D1Device> d2d;
  com_ptr<IDWriteFactory> write;
  Renderer renderer;
  std::mutex lock; // the frames come in another thread
  dx::Direct3D11::IDirect3DDevice captureDevice{nullptr};
  wgc::GraphicsCaptureItem item{nullptr};
  wgc::Direct3D11CaptureFramePool pool{nullptr};
  wgc::GraphicsCaptureSession session{nullptr};
  winrt::Windows::Graphics::SizeInt32 poolSize{};
  com_ptr<ID3D11Texture2D> last;
  int arrived = 0, skipped = 0;
  std::atomic<bool> night{true};
  ULONGLONG toneRead = 0;
  float toneShown = 1;
  std::wstring title;
  wuc::CompositionDrawingSurface drawn[2]{nullptr, nullptr}; // the labels, for light and dark
  Item pressed, hover;
  POINT down{};
  bool tracking = false;

  /// Where everything goes, from where the browser is.
  void measure() {
    check_hresult(DwmGetWindowAttribute(browser, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof frame));
    scale = GetDpiForWindow(browser) / 96.f;
    region = {frame.left, frame.top, frame.right, frame.top + LONG(76 * scale)};
    arrange();
  }

  void arrange() {
    const float w = (frame.right - frame.left) / scale, top = 10, bottom = 50, gap = 10, edge = 12;
    const auto box = [&](float l, float t, float r, float b) { return D2D1::RectF(l * scale, t * scale, r * scale, b * scale); };
    items.clear();
    const auto button = [&](Part p, float x, float size = 32) { items.push_back({p, 0, box(x, 30 - size / 2, x + size, 30 + size / 2)}); };
    const float left = 192, right = 80;
    slabs[0] = box(edge, top, edge + left, bottom);
    button(Part::Close, edge + 10, 28), button(Part::Minimise, edge + 40, 28), button(Part::Maximise, edge + 70, 28);
    button(Part::Back, edge + 114), button(Part::Forward, edge + 150);
    slabs[2] = box(w - edge - right, top, w - edge, bottom);
    button(Part::New, w - edge - right + 6), button(Part::Menu, w - edge - 38);
    // The tabs share the middle. A few do not need all of it, and then they stay centred.
    const float from = edge + left + gap, to = w - edge - right - gap, room = std::max(120.f, to - from);
    const size_t n = std::max<size_t>(1, tabs.size());
    const float width = typing ? std::min(room, 720.f) : std::min(room, n == 1 ? 560.f : 240.f + 220.f * n);
    const float x = std::clamp((w - width) / 2, from, std::max(from, to - width));
    slabs[1] = box(x, top, x + width, bottom);
    if (typing || tabs.empty()) return;
    // The one in front is wider, for the address.
    const float each = std::max(36.f, std::min(220.f, (width - 8) * (n > 1 ? 0.62f : 1.f) / std::max<size_t>(1, n - 1)));
    const float front = std::max(60.f, width - 8 - each * (n - 1));
    float at = x + 4;
    for (auto& t : tabs) {
      const float size = t.active ? front : each;
      if (at + size > x + width + 1) break;
      items.push_back({Part::Tab, t.id, box(at, 14, at + size, 46)});
      if (size > 90) items.push_back({Part::Shut, t.id, box(at + 5, 18, at + 29, 42)});
      if (t.active && size > 140) items.push_back({Part::Reload, t.id, box(at + size - 30, 18, at + size - 6, 42)});
      at += size;
    }
  }

  /// The engine's own bar pushes the page down when it comes out.
  bool engineBar() const {
    struct Search { LONG top = LONG_MAX; } s;
    EnumChildWindows(browser, [](HWND h, LPARAM l) -> BOOL {
      wchar_t name[64]{};
      RECT r;
      if (GetClassName(h, name, 64) && !wcscmp(name, L"Chrome_RenderWidgetHostHWND") && IsWindowVisible(h) && GetWindowRect(h, &r) && r.right - r.left > 200)
        reinterpret_cast<Search*>(l)->top = std::min(reinterpret_cast<Search*>(l)->top, r.top);
      return TRUE;
    }, LPARAM(&s));
    RECT r;
    DwmGetWindowAttribute(browser, DWMWA_EXTENDED_FRAME_BOUNDS, &r, sizeof r);
    return s.top != LONG_MAX && s.top - r.top > 20 * scale;
  }

  /// The engine puts its bar away when the mouse tells it to, and it may be elsewhere.
  void hideBar() {
    POINT p;
    RECT c;
    if (!GetCursorPos(&p) || !GetClientRect(browser, &c)) return;
    if (PtInRect(&frame, p)) ScreenToClient(browser, &p);
    else p = {c.right / 2, c.bottom - 2};
    PostMessage(browser, WM_MOUSEMOVE, 0, MAKELPARAM(p.x, p.y));
  }

  bool fullscreen() const {
    MONITORINFO m{sizeof m};
    GetMonitorInfo(MonitorFromWindow(browser, MONITOR_DEFAULTTONEAREST), &m);
    RECT r;
    GetWindowRect(browser, &r);
    return !IsZoomed(browser) && r.left <= m.rcMonitor.left && r.top <= m.rcMonitor.top && r.right >= m.rcMonitor.right && r.bottom >= m.rcMonitor.bottom;
  }

  void follow() {
    const bool out = engineBar();
    const bool show = IsWindowVisible(browser) && !IsIconic(browser) && !fullscreen() && !out;
    if (out) SetTimer(glassWindow, 4, 400, nullptr); // until it goes
    else KillTimer(glassWindow, 4);
    if (show) {
      const RECT before = region, was = frame;
      std::scoped_lock l(lock);
      measure();
      const bool sized = region.right - region.left != before.right - before.left || region.bottom - region.top != before.bottom - before.top;
      if (sized || frame.right - frame.left != was.right - was.left) resize();
      if (sized || before.left - was.left != region.left - frame.left) redraw();
    }
    const UINT flags = SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER | (show == shown ? 0 : show ? SWP_SHOWWINDOW : SWP_HIDEWINDOW);
    HDWP d = BeginDeferWindowPos(2);
    if (d) d = DeferWindowPos(d, glassWindow, nullptr, region.left, region.top, region.right - region.left, region.bottom - region.top, flags);
    if (d) d = DeferWindowPos(d, inputWindow, nullptr, region.left, region.top, region.right - region.left, region.bottom - region.top, flags);
    if (d) EndDeferWindowPos(d);
    shown = show;
    if (typing) show ? placeField() : stopTyping();
  }

  void resize() {
    const float w = float(region.right - region.left), h = float(region.bottom - region.top);
    renderer.resize(UINT(w), UINT(h));
    Params& p = renderer.base;
    p.size[0] = w, p.size[1] = h, p.scale = scale, p.dark = toneShown;
    if (!glass) return;
    glass.Size({w, h});
    shape();
  }

  /// The slabs have moved or changed: the glass, what takes the mouse, and what is drawn.
  void shape() {
    Params& p = renderer.base;
    p.count = 3;
    for (int i = 0; i < 3; i++) {
      const auto& s = slabs[i];
      const float v[4]{(s.left + s.right) / 2, (s.top + s.bottom) / 2, (s.right - s.left) / 2, (s.bottom - s.top) / 2};
      std::copy_n(v, 4, p.shapes[i]);
    }
    HRGN all = CreateRectRgn(0, 0, region.right - region.left, LONG(7 * scale));
    for (auto& s : slabs) {
      const int round = int(s.bottom - s.top);
      HRGN one = CreateRoundRectRgn(int(s.left), int(s.top), int(s.right) + 1, int(s.bottom) + 1, round, round);
      CombineRgn(all, all, one, RGN_OR);
      DeleteObject(one);
    }
    SetWindowRgn(inputWindow, all, FALSE); // Windows keeps it
    paint();
  }

  /// Other tabs, or typing: the browser is where it was.
  void rearrange() {
    std::scoped_lock l(lock);
    arrange();
    shape();
    redraw();
  }

  void paint() { for (int i = 0; i < 2; i++) drawLabel(label[i], i == 1); }

  void redraw() {
    if (options.simple) { const float z[2]{0, 0}, o[2]{1, 1}; renderer.draw(nullptr, z, o); return; }
    if (!last) return;
    D3D11_TEXTURE2D_DESC d;
    last->GetDesc(&d);
    const float offset[2]{float(region.left - frame.left) / d.Width, float(region.top - frame.top) / d.Height};
    const float extent[2]{renderer.base.size[0] / d.Width, renderer.base.size[1] / d.Height};
    renderer.draw(last.get(), offset, extent);
    const auto now = GetTickCount64();
    if (now - toneRead < 120) { PostMessage(glassWindow, WM_APP, 1, 0); return; }
    toneRead = now;
    const float l = renderer.brightness();
    if (night ? l > 0.60f : l < 0.42f) night = !night, PostMessage(glassWindow, WM_APP, 0, 0);
  }

  void readTone() {
    KillTimer(glassWindow, 2);
    std::scoped_lock l(lock);
    toneRead = 0;
    redraw();
  }
  void changeTone() {
    SetTimer(glassWindow, 3, 15, nullptr);
    for (int i = 0; i < 2; i++) {
      auto a = compositor.CreateScalarKeyFrameAnimation();
      a.InsertKeyFrame(1, (i == 1) == night ? 1.f : 0.f);
      a.Duration(std::chrono::milliseconds(180));
      label[i].StartAnimation(L"Opacity", a);
    }
  }
  void stepTone() {
    std::scoped_lock l(lock);
    const float goal = night ? 1.f : 0.f;
    toneShown += std::clamp(goal - toneShown, -0.09f, 0.09f);
    renderer.base.dark = toneShown;
    if (toneShown == goal) KillTimer(glassWindow, 3);
    redraw();
  }

  /// Whether the frame changed under the glass. Without the answer, it is taken as yes.
  bool touches(wgc::Direct3D11CaptureFrame const& f) {
    if (options.everything) return true;
    com_ptr<ICaptureFrame2> f2;
    winrt::Windows::Foundation::Collections::IVectorView<winrt::Windows::Graphics::RectInt32> list{nullptr};
    if (FAILED(winrt::get_unknown(f)->QueryInterface(__uuidof(ICaptureFrame2), f2.put_void())) || FAILED(f2->get_DirtyRegions(winrt::put_abi(list))) || !list) return true;
    const LONG l = region.left - frame.left, t = region.top - frame.top, r = region.right - frame.left, b = region.bottom - frame.top;
    for (auto const& d : list) if (d.X < r && d.X + d.Width > l && d.Y < b && d.Y + d.Height > t) return true;
    return false;
  }

  void arrive(wgc::Direct3D11CaptureFramePool const& from) {
    wgc::Direct3D11CaptureFrame newest{nullptr};
    std::unique_lock l(lock);
    bool changed = first;
    while (auto next = from.TryGetNextFrame()) {
      changed |= touches(next);
      if (newest) newest.Close();
      newest = next;
      arrived++;
    }
    if (!newest) return;
    com_ptr<ID3D11Texture2D> texture;
    check_hresult(newest.Surface().as<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>()->GetInterface(IID_PPV_ARGS(texture.put())));
    last = texture, first = false;
    if (changed) redraw();
    else skipped++;
    const auto size = newest.ContentSize();
    newest.Close();
    if (size != poolSize && size.Width > 0 && size.Height > 0) {
      poolSize = size, first = true;
      l.unlock();
      from.Recreate(captureDevice, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size);
    }
  }

  void capture() {
    auto interop = winrt::get_activation_factory<wgc::GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
    check_hresult(interop->CreateForWindow(browser, winrt::guid_of<ABI::Windows::Graphics::Capture::IGraphicsCaptureItem>(), winrt::put_abi(item)));
    poolSize = item.Size();
    say("capturing %dx%d, frame %dx%d", poolSize.Width, poolSize.Height, int(frame.right - frame.left), int(frame.bottom - frame.top));
    pool = wgc::Direct3D11CaptureFramePool::CreateFreeThreaded(captureDevice, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, poolSize);
    pool.FrameArrived([this](auto const& p, auto const&) {
      try { arrive(p); } catch (winrt::hresult_error const& e) { say("frame: 0x%08X", unsigned(e.code())); }
    });
    session = pool.CreateCaptureSession(item);
    session.IsCursorCaptureEnabled(false);
    try { session.IsBorderRequired(false); } catch (winrt::hresult_error const& e) { say("border: 0x%08X", unsigned(e.code())); }
    com_ptr<ICaptureSession5> fast;
    if (!options.slow && SUCCEEDED(winrt::get_unknown(session)->QueryInterface(__uuidof(ICaptureSession5), fast.put_void()))) say("fast: 0x%08X", unsigned(fast->put_MinUpdateInterval(10000)));
    com_ptr<ICaptureSession4> dirty;
    if (SUCCEEDED(winrt::get_unknown(session)->QueryInterface(__uuidof(ICaptureSession4), dirty.put_void()))) say("dirty: 0x%08X", unsigned(dirty->put_DirtyRegionMode(0)));
    session.StartCapture();
  }

  Item at(LONG x, LONG y) const {
    Item found; // the last one is on top
    for (auto& i : items) if (x >= i.at.left && x < i.at.right && y >= i.at.top && y < i.at.bottom) found = i;
    return found;
  }

  com_ptr<IDWriteTextLayout> text(const std::wstring& s, float width, float size, DWRITE_FONT_WEIGHT weight, bool centred) {
    com_ptr<IDWriteTextFormat> format;
    check_hresult(write->CreateTextFormat(L"Segoe UI", nullptr, weight, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, size * scale, L"", format.put()));
    format->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
    format->SetTextAlignment(centred ? DWRITE_TEXT_ALIGNMENT_CENTER : DWRITE_TEXT_ALIGNMENT_LEADING);
    format->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
    if (centred) {
      DWRITE_TRIMMING trim{DWRITE_TRIMMING_GRANULARITY_CHARACTER};
      com_ptr<IDWriteInlineObject> dots;
      check_hresult(write->CreateEllipsisTrimmingSign(format.get(), dots.put()));
      format->SetTrimming(&trim, dots.get());
    }
    com_ptr<IDWriteTextLayout> layout;
    check_hresult(write->CreateTextLayout(s.c_str(), UINT32(s.size()), format.get(), std::max(1.f, width), slabs[1].bottom - slabs[1].top, layout.put()));
    return layout;
  }

  void drawLabel(wuc::SpriteVisual const& visual, bool light) {
    const float w = float(region.right - region.left), h = float(region.bottom - region.top);
    auto& surface = drawn[light];
    if (!surface || surface.Size() != winrt::Windows::Foundation::Size{w, h}) {
      surface = drawing.CreateDrawingSurface({w, h}, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, dx::DirectXAlphaMode::Premultiplied);
      visual.Size({w, h});
      visual.Brush(compositor.CreateSurfaceBrush(surface));
    }
    auto interop = surface.as<ABI_UC::ICompositionDrawingSurfaceInterop>();
    com_ptr<ID2D1DeviceContext> c;
    POINT o{};
    check_hresult(interop->BeginDraw(nullptr, IID_PPV_ARGS(c.put()), &o));
    c->Clear(D2D1::ColorF(0, 0));
    c->SetTransform(D2D1::Matrix3x2F::Translation(float(o.x), float(o.y)));
    c->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
    com_ptr<ID2D1SolidColorBrush> ink, wash;
    check_hresult(c->CreateSolidColorBrush(light ? D2D1::ColorF(0.97f, 0.98f, 1.f) : D2D1::ColorF(0.07f, 0.08f, 0.10f), ink.put()));
    check_hresult(c->CreateSolidColorBrush(light ? D2D1::ColorF(1.f, 1.f, 1.f) : D2D1::ColorF(0.f, 0.f, 0.f), wash.put()));
    com_ptr<ID2D1Factory> factory;
    d2d->GetFactory(factory.put());
    com_ptr<ID2D1StrokeStyle> round;
    check_hresult(factory->CreateStrokeStyle(D2D1::StrokeStyleProperties(D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND, D2D1_LINE_JOIN_ROUND), nullptr, 0, round.put()));
    const auto pill = [&](D2D1_RECT_F r, float strength) {
      wash->SetOpacity(strength);
      const float k = (r.bottom - r.top) / 2;
      c->FillRoundedRectangle({r, k, k}, wash.get());
    };
    const float u = scale;
    for (auto& i : items) {
      const float x = (i.at.left + i.at.right) / 2, y = (i.at.top + i.at.bottom) / 2;
      const auto line = [&](float x0, float y0, float x1, float y1, float thick = 1.6f) { c->DrawLine({x + x0 * u, y + y0 * u}, {x + x1 * u, y + y1 * u}, ink.get(), thick * u, round.get()); };
      const bool over = hover == i;
      const Tab* tab = nullptr;
      for (auto& t : tabs) if (t.id == i.id) tab = &t;
      ink->SetOpacity(1);
      switch (i.part) {
        case Part::Close: case Part::Minimise: case Part::Maximise: {
          const D2D1_RECT_F disc{x - 11 * u, y - 11 * u, x + 11 * u, y + 11 * u};
          if (over && i.part == Part::Close) {
            com_ptr<ID2D1SolidColorBrush> red;
            check_hresult(c->CreateSolidColorBrush(D2D1::ColorF(0.86f, 0.22f, 0.24f), red.put()));
            c->FillEllipse({{x, y}, 11 * u, 11 * u}, red.get());
          } else pill(disc, over ? 0.26f : 0.12f);
          if (i.part == Part::Close) line(-3.4f, -3.4f, 3.4f, 3.4f, 1.4f), line(3.4f, -3.4f, -3.4f, 3.4f, 1.4f);
          else if (i.part == Part::Minimise) line(-4, 0, 4, 0, 1.4f);
          else if (IsZoomed(browser)) c->DrawRoundedRectangle({{x - 4 * u, y - 2 * u, x + 2 * u, y + 4 * u}, u, u}, ink.get(), 1.3f * u), line(-1, -4, 4, -4, 1.3f), line(4, -4, 4, 1, 1.3f);
          else c->DrawRoundedRectangle({{x - 4 * u, y - 4 * u, x + 4 * u, y + 4 * u}, 1.5f * u, 1.5f * u}, ink.get(), 1.4f * u);
          break;
        }
        case Part::Back: if (over) pill(i.at, 0.14f); line(2.5f, -6, -3.5f, 0, 1.8f), line(-3.5f, 0, 2.5f, 6, 1.8f); break;
        case Part::Forward: if (over) pill(i.at, 0.14f); line(-2.5f, -6, 3.5f, 0, 1.8f), line(3.5f, 0, -2.5f, 6, 1.8f); break;
        case Part::New: if (over) pill(i.at, 0.14f); line(-6.5f, 0, 6.5f, 0, 1.8f), line(0, -6.5f, 0, 6.5f, 1.8f); break;
        case Part::Menu: if (over) pill(i.at, 0.14f); line(-6.5f, -4.5f, 6.5f, -4.5f, 1.7f), line(-6.5f, 0, 6.5f, 0, 1.7f), line(-6.5f, 4.5f, 6.5f, 4.5f, 1.7f); break;
        case Part::Tab: {
          if (!tab) break;
          if (tab->active && tabs.size() > 1) pill(i.at, light ? 0.16f : 0.09f);
          else if (over && !tab->active) pill(i.at, 0.08f);
          const float inner = i.at.right - i.at.left - 68 * u;
          const std::wstring& name = tab->active && !tab->host.empty() ? tab->host : tab->title;
          if (inner < 12 * u) { ink->SetOpacity(0.8f); c->DrawTextLayout({i.at.left, i.at.top - 4 * u}, text(name.substr(0, 1), i.at.right - i.at.left, 13, DWRITE_FONT_WEIGHT_SEMI_BOLD, true).get(), ink.get()); break; }
          ink->SetOpacity(tab->active ? 1.f : 0.78f);
          c->DrawTextLayout({i.at.left + 34 * u, i.at.top - 4 * u}, text(name, inner, tab->active ? 14.f : 13.f, tab->active ? DWRITE_FONT_WEIGHT_SEMI_BOLD : DWRITE_FONT_WEIGHT_NORMAL, true).get(), ink.get());
          break;
        }
        case Part::Shut: {
          // Out of the way until the mouse is on its tab.
          if (hover.id != i.id || !hover.id) break;
          if (over) pill(i.at, 0.16f);
          ink->SetOpacity(0.85f);
          line(-3.6f, -3.6f, 3.6f, 3.6f, 1.5f), line(3.6f, -3.6f, -3.6f, 3.6f, 1.5f);
          break;
        }
        case Part::Reload: {
          if (over) pill(i.at, 0.16f);
          ink->SetOpacity(tab && tab->loading ? 0.45f : 0.85f);
          com_ptr<ID2D1PathGeometry> arc;
          com_ptr<ID2D1GeometrySink> sink;
          check_hresult(factory->CreatePathGeometry(arc.put()));
          check_hresult(arc->Open(sink.put()));
          sink->BeginFigure({x + 4.6f * u, y - 2.2f * u}, D2D1_FIGURE_BEGIN_HOLLOW);
          sink->AddArc({{x + 5 * u, y + 1 * u}, {5.1f * u, 5.1f * u}, 0, D2D1_SWEEP_DIRECTION_COUNTER_CLOCKWISE, D2D1_ARC_SIZE_LARGE});
          sink->EndFigure(D2D1_FIGURE_END_OPEN);
          check_hresult(sink->Close());
          c->DrawGeometry(arc.get(), ink.get(), 1.5f * u, round.get());
          line(4.9f, -5.6f, 4.9f, -2, 1.5f), line(4.9f, -2, 1.4f, -2, 1.5f);
          break;
        }
        default: break;
      }
    }
    ink->SetOpacity(1);
    if (typing) drawTyping(c.get(), ink.get(), wash.get(), light);
    else if (tabs.empty()) c->DrawTextLayout({slabs[1].left + 20 * u, slabs[1].top}, text(title, slabs[1].right - slabs[1].left - 40 * u, 14, DWRITE_FONT_WEIGHT_SEMI_BOLD, true).get(), ink.get());
    check_hresult(interop->EndDraw());
  }

  // --- The address. A real text box takes the keys, the mouse and the clipboard, but it
  // cannot be seen: what it holds is drawn on the glass.

  void placeField() {
    const int l = int(slabs[1].left + 20 * scale), r = int(slabs[1].right - 20 * scale), high = int(22 * scale);
    const int t = int((slabs[1].top + slabs[1].bottom) / 2) - high / 2;
    SetWindowPos(field, nullptr, region.left + l, region.top + t, r - l, high, SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW);
    SetWindowPos(edit, nullptr, 0, 0, r - l, high, SWP_NOACTIVATE | SWP_NOZORDER);
  }

  void startTyping() {
    if (!linked || !shown) return;
    std::wstring now;
    for (auto& t : tabs) if (t.active) now = t.url;
    typing = true, caret = true;
    rearrange();
    if (font) DeleteObject(font);
    font = CreateFont(-int(14 * scale + 0.5f), 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
    SendMessage(edit, WM_SETFONT, WPARAM(font), FALSE);
    SendMessage(edit, EM_SETMARGINS, EC_LEFTMARGIN | EC_RIGHTMARGIN, 0);
    SetWindowText(edit, now.c_str());
    SendMessage(edit, EM_SETSEL, 0, -1);
    placeField();
    SetForegroundWindow(field);
    SetFocus(edit);
    readField(true);
    SetTimer(glassWindow, 5, 25, nullptr);
  }

  void stopTyping(bool back = false) {
    if (!typing) return;
    typing = false;
    KillTimer(glassWindow, 5);
    if (back) SetForegroundWindow(browser);
    ShowWindow(field, SW_HIDE);
    rearrange();
  }

  void submit() {
    json::JsonObject m;
    m.Insert(L"do", json::JsonValue::CreateStringValue(L"open"));
    m.Insert(L"text", json::JsonValue::CreateStringValue(typed));
    bridge.send(winrt::to_string(m.Stringify()));
    stopTyping(true);
  }

  void readField(bool always = false) {
    std::wstring now(size_t(GetWindowTextLength(edit)) + 1, 0);
    now.resize(size_t(GetWindowText(edit, now.data(), int(now.size()))));
    const DWORD chosen = DWORD(SendMessage(edit, EM_GETSEL, 0, 0));
    const bool lit = GetTickCount64() / 530 % 2 == 0;
    if (!always && now == typed && chosen == selection && lit == caret) return;
    typed = now, selection = chosen, caret = lit;
    std::scoped_lock l(lock);
    paint();
  }

  void drawTyping(ID2D1DeviceContext* c, ID2D1SolidColorBrush* ink, ID2D1SolidColorBrush* wash, bool light) {
    const float l = slabs[1].left + 20 * scale, r = slabs[1].right - 20 * scale, top = slabs[1].top, high = slabs[1].bottom - top;
    if (typed.empty()) {
      ink->SetOpacity(0.6f);
      c->DrawTextLayout({l + 4 * scale, top}, text(L"Buscar o escribir una dirección", r - l, 14, DWRITE_FONT_WEIGHT_NORMAL, false).get(), ink);
      ink->SetOpacity(1);
    }
    auto layout = text(typed, 1e5f, 14, DWRITE_FONT_WEIGHT_NORMAL, false);
    // Where the box has scrolled to.
    const LRESULT start = typed.empty() ? 0 : SendMessage(edit, EM_POSFROMCHAR, 0, 0);
    const float x = l + (start == -1 ? 0.f : float(short(LOWORD(start))));
    const auto place = [&](UINT32 at) {
      float px = 0, py = 0;
      DWRITE_HIT_TEST_METRICS m;
      if (!typed.empty()) layout->HitTestTextPosition(std::min(at, UINT32(typed.size())), FALSE, &px, &py, &m);
      return x + px;
    };
    c->PushAxisAlignedClip({l - 2, top, r + 2, top + high}, D2D1_ANTIALIAS_MODE_ALIASED);
    const UINT32 from = LOWORD(selection), to = HIWORD(selection);
    if (from != to) {
      com_ptr<ID2D1SolidColorBrush> blue;
      check_hresult(c->CreateSolidColorBrush(D2D1::ColorF(0.23f, 0.51f, 0.96f, light ? 0.65f : 0.35f), blue.put()));
      c->FillRoundedRectangle({{place(from), top + 9 * scale, place(to), top + high - 9 * scale}, 3 * scale, 3 * scale}, blue.get());
    } else if (caret) {
      wash->SetOpacity(1);
      const float at = place(to);
      c->FillRectangle({at, top + 11 * scale, at + 1.5f * scale, top + high - 11 * scale}, ink);
    }
    c->DrawTextLayout({x, top}, layout.get(), ink);
    c->PopAxisAlignedClip();
  }

  // --- What the extension says, in this thread.

  void heard(const std::string& message) {
    if (message.empty()) {
      linked = false, tabs.clear();
      stopTyping();
      return rearrange();
    }
    linked = true;
    json::JsonObject m;
    if (!json::JsonObject::TryParse(winrt::to_hstring(message), m) || !m.HasKey(L"tabs")) return;
    std::vector<Tab> now;
    for (auto const& v : m.GetNamedArray(L"tabs")) {
      const auto o = v.GetObject();
      now.push_back({int(o.GetNamedNumber(L"id", 0)), o.GetNamedBoolean(L"active", false), o.GetNamedBoolean(L"loading", false), o.GetNamedBoolean(L"secure", false),
        std::wstring(o.GetNamedString(L"title", L"")), std::wstring(o.GetNamedString(L"host", L"")), std::wstring(o.GetNamedString(L"url", L""))});
    }
    const auto front = [](std::vector<Tab> const& l) { for (auto& t : l) if (t.active) return t.id; return 0; };
    const bool other = front(now) != front(tabs);
    tabs = std::move(now);
    if (other && typing) stopTyping();
    else rearrange();
    if (other && fresh) fresh = false, startTyping();
  }

  void rename() {
    wchar_t name[300]{};
    GetWindowText(browser, name, 300);
    title = name;
    for (const auto* end : {L" - Helium", L" - NOVA", L" - Chromium"}) if (title.ends_with(end)) title.resize(title.size() - wcslen(end));
    if (tabs.empty() && glass) {
      std::scoped_lock l(lock);
      paint();
    }
  }

  void ask(const wchar_t* what, int id = 0) {
    fresh = !wcscmp(what, L"new");
    json::JsonObject m;
    m.Insert(L"do", json::JsonValue::CreateStringValue(what));
    m.Insert(L"id", json::JsonValue::CreateNumberValue(id));
    if (bridge.send(winrt::to_string(m.Stringify()))) return;
    // Without the extension, the messages that Windows has for the keys of a keyboard.
    const short key = !wcscmp(what, L"back") ? APPCOMMAND_BROWSER_BACKWARD : !wcscmp(what, L"forward") ? APPCOMMAND_BROWSER_FORWARD : !wcscmp(what, L"reload") ? APPCOMMAND_BROWSER_REFRESH : !wcscmp(what, L"new") ? APPCOMMAND_NEW : 0;
    if (key) PostMessage(browser, WM_APPCOMMAND, WPARAM(browser), MAKELPARAM(0, key));
  }

  void press(const Item& i) {
    say("press %d %d", int(i.part), i.id);
    const auto system = [this](WPARAM c) { PostMessage(browser, WM_SYSCOMMAND, c, 0); };
    switch (i.part) {
      case Part::Close: return system(SC_CLOSE);
      case Part::Minimise: return system(SC_MINIMIZE);
      case Part::Maximise: return system(IsZoomed(browser) ? SC_RESTORE : SC_MAXIMIZE);
      case Part::Back: return ask(L"back");
      case Part::Forward: return ask(L"forward");
      case Part::Reload: return ask(L"reload");
      case Part::New: return ask(L"new");
      case Part::Menu: return ask(L"menu");
      case Part::Shut: return ask(L"shut", i.id);
      case Part::Tab:
        for (auto& t : tabs) if (t.id == i.id) return t.active ? startTyping() : ask(L"go", i.id);
        return;
      default: return;
    }
  }

  /// The browser moves itself, so that Snap is Windows' own.
  void grab(WPARAM where, UINT message = WM_NCLBUTTONDOWN) {
    POINT p;
    GetCursorPos(&p);
    ReleaseCapture();
    pressed = {};
    SetForegroundWindow(browser);
    PostMessage(browser, message, where, MAKELPARAM(p.x, p.y));
  }

  void over(Item i) {
    if (i == hover) return;
    hover = i;
    std::scoped_lock l(lock);
    paint();
  }

  /// The keys that would bring the engine's bar out are ours while its window is in front.
  void keys(bool on) {
    static constexpr UINT list[][2]{{MOD_CONTROL, 'L'}, {MOD_CONTROL, 'K'}, {MOD_CONTROL, 'E'}, {MOD_ALT, 'D'}, {MOD_CONTROL, 'T'}};
    for (int i = 0; i < 5; i++) on ? RegisterHotKey(glassWindow, i + 1, list[i][0] | MOD_NOREPEAT, list[i][1]) : UnregisterHotKey(glassWindow, i + 1);
  }

  void create() {
    DispatcherQueueOptions o{sizeof o, DQTYPE_THREAD_CURRENT, DQTAT_COM_STA};
    check_hresult(CreateDispatcherQueueController(o, reinterpret_cast<ABI::Windows::System::IDispatcherQueueController**>(winrt::put_abi(queue))));
    compositor = wuc::Compositor();
    auto desktop = compositor.as<ABI_UC::Desktop::ICompositorDesktopInterop>();
    check_hresult(desktop->CreateDesktopWindowTarget(glassWindow, FALSE, reinterpret_cast<ABI_UC::Desktop::IDesktopWindowTarget**>(winrt::put_abi(target))));
    root = compositor.CreateContainerVisual();
    root.RelativeSizeAdjustment({1, 1});
    target.Root(root);
    renderer.create();
    night = options.dark, toneShown = night ? 1.f : 0.f;
    measure();
    resize();
    auto interop = compositor.as<ABI_UC::ICompositorInterop>();
    wuc::ICompositionSurface surface{nullptr};
    check_hresult(interop->CreateCompositionSurfaceForSwapChain(renderer.chain.get(), reinterpret_cast<ABI_UC::ICompositionSurface**>(winrt::put_abi(surface))));
    check_hresult(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), reinterpret_cast<IUnknown**>(write.put())));
    // The labels have a device of their own. Direct2D sends its work when it sees fit, and
    // on a shared one it got in between the steps of the glass, which left them blank.
    com_ptr<ID3D11Device> labels;
    if (FAILED(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION, labels.put(), nullptr, nullptr)))
      check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION, labels.put(), nullptr, nullptr));
    check_hresult(D2D1CreateDevice(labels.as<IDXGIDevice>().get(), nullptr, d2d.put()));
    auto dxgi = renderer.device.as<IDXGIDevice>();
    check_hresult(interop->CreateGraphicsDevice(d2d.get(), reinterpret_cast<ABI_UC::ICompositionGraphicsDevice**>(winrt::put_abi(drawing))));
    winrt::com_ptr<::IInspectable> inspectable;
    check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(), inspectable.put()));
    captureDevice = inspectable.as<dx::Direct3D11::IDirect3DDevice>();
    glass = compositor.CreateSpriteVisual();
    glass.Brush(compositor.CreateSurfaceBrush(surface));
    root.Children().InsertAtTop(glass);
    for (auto& l : label) l = compositor.CreateSpriteVisual(), root.Children().InsertAtTop(l);
    label[night ? 0 : 1].Opacity(0);
    resize();
    rename();
    const bool open = bridge.start([this](std::string m) { PostMessage(glassWindow, WM_APP + 1, 0, LPARAM(new std::string(std::move(m)))); });
    say("bridge: %d", open);
    if (options.simple) redraw();
    else capture();
  }

  void second() {
    std::scoped_lock l(lock);
    say("fps captured=%d drawn=%d gpu_ms=%.3f skipped=%d", arrived, renderer.drawn, renderer.timed ? renderer.gpuMs / renderer.timed : 0.0, skipped);
    arrived = skipped = renderer.drawn = renderer.timed = 0, renderer.gpuMs = 0;
  }
} overlay;

static LRESULT CALLBACK glassProcedure(HWND h, UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case WM_APP:
      if (w) SetTimer(h, 2, 150, nullptr);
      else overlay.changeTone();
      return 0;
    case WM_APP + 1: {
      std::unique_ptr<std::string> message(reinterpret_cast<std::string*>(l));
      try { overlay.heard(*message); } catch (winrt::hresult_error const& e) { say("message: 0x%08X", unsigned(e.code())); }
      return 0;
    }
    case WM_HOTKEY:
      if (w == 5) overlay.ask(L"new");
      else overlay.startTyping();
      return 0;
    case WM_TIMER:
      if (w == 1) overlay.second();
      if (w == 2) overlay.readTone();
      if (w == 3) overlay.stepTone();
      if (w == 4) overlay.hideBar(), overlay.follow();
      if (w == 5) overlay.readField();
      return 0;
    case WM_DESTROY:
      if (overlay.session) overlay.session.Close(), overlay.pool.Close();
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProc(h, m, w, l);
}

static LRESULT CALLBACK inputProcedure(HWND h, UINT m, WPARAM w, LPARAM l) {
  const POINT p{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
  const bool edge = p.y < 7 * overlay.scale;
  switch (m) {
    case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
    case WM_MOUSEMOVE:
      if (!overlay.tracking) {
        TRACKMOUSEEVENT e{sizeof e, TME_LEAVE, h, 0};
        overlay.tracking = TrackMouseEvent(&e);
      }
      SetCursor(LoadCursor(nullptr, edge && !IsZoomed(overlay.browser) && p.y < 5 * overlay.scale ? IDC_SIZENS : IDC_ARROW));
      if (w & MK_LBUTTON && (abs(p.x - overlay.down.x) > 6 || abs(p.y - overlay.down.y) > 6) && overlay.pressed.part == Part::Tab) overlay.grab(HTCAPTION);
      else overlay.over(overlay.at(p.x, p.y));
      return 0;
    case WM_MOUSELEAVE:
      overlay.tracking = false;
      overlay.over({});
      return 0;
    case WM_LBUTTONDOWN:
      overlay.down = p;
      overlay.pressed = overlay.at(p.x, p.y);
      if (overlay.pressed.part != Part::None) SetCapture(h);
      else overlay.grab(edge && !IsZoomed(overlay.browser) && p.y < 5 * overlay.scale ? HTTOP : HTCAPTION);
      return 0;
    case WM_LBUTTONDBLCLK:
      if (overlay.at(p.x, p.y).part == Part::None) overlay.grab(HTCAPTION, WM_NCLBUTTONDBLCLK);
      else overlay.pressed = overlay.at(p.x, p.y), SetCapture(h);
      return 0;
    case WM_LBUTTONUP: {
      const Item i = overlay.pressed;
      overlay.pressed = {};
      ReleaseCapture();
      if (i.part != Part::None && i == overlay.at(p.x, p.y)) overlay.press(i);
      return 0;
    }
    case WM_MBUTTONUP:
      if (const Item i = overlay.at(p.x, p.y); i.id) overlay.ask(L"shut", i.id);
      return 0;
    case WM_MOUSEWHEEL:
      PostMessage(overlay.browser, m, w, l);
      return 0;
  }
  return DefWindowProc(h, m, w, l);
}

static LRESULT CALLBACK fieldProcedure(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_ACTIVATE && LOWORD(w) == WA_INACTIVE) overlay.stopTyping();
  if (m == WM_SETFOCUS) return SetFocus(overlay.edit), 0;
  return DefWindowProc(h, m, w, l);
}

static WNDPROC editProcedure;
static LRESULT CALLBACK keysOfEdit(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_KEYDOWN && w == VK_RETURN) return overlay.submit(), 0;
  if (m == WM_KEYDOWN && w == VK_ESCAPE) return overlay.stopTyping(true), 0;
  if (m == WM_CHAR && (w == VK_RETURN || w == VK_ESCAPE)) return 0; // no beep
  return CallWindowProc(editProcedure, h, m, w, l);
}

static void CALLBACK changed(HWINEVENTHOOK, DWORD event, HWND h, LONG object, LONG child, DWORD, DWORD) {
  if (event == EVENT_SYSTEM_FOREGROUND) return overlay.keys(h == overlay.browser);
  if (object != OBJID_WINDOW || child != CHILDID_SELF) return;
  if (h != overlay.browser) { // the page's own window tells when the engine's bar comes out
    if (event != EVENT_OBJECT_DESTROY && GetAncestor(h, GA_ROOT) == overlay.browser) overlay.follow();
    return;
  }
  if (event == EVENT_OBJECT_DESTROY) PostQuitMessage(0);
  else if (event == EVENT_OBJECT_NAMECHANGE) overlay.rename();
  else overlay.follow();
}

/// The browser's window: the largest of the engine that `root` started, or of `root` itself.
static HWND findBrowser(DWORD root) {
  std::vector<DWORD> family{root};
  HANDLE s = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  PROCESSENTRY32 e{sizeof e};
  std::vector<std::pair<DWORD, DWORD>> all;
  if (s != INVALID_HANDLE_VALUE) {
    for (BOOL ok = Process32First(s, &e); ok; ok = Process32Next(s, &e)) all.push_back({e.th32ProcessID, e.th32ParentProcessID});
    CloseHandle(s);
  }
  for (size_t i = 0; i < family.size(); i++) for (auto [id, parent] : all) if (parent == family[i] && std::find(family.begin(), family.end(), id) == family.end()) family.push_back(id);
  struct Search { std::vector<DWORD>* family; HWND best = nullptr; LONG area = 0; } search{&family};
  EnumWindows([](HWND h, LPARAM l) -> BOOL {
    auto& q = *reinterpret_cast<Search*>(l);
    DWORD id;
    GetWindowThreadProcessId(h, &id);
    wchar_t name[64]{};
    GetClassName(h, name, 64);
    RECT r;
    if (std::find(q.family->begin(), q.family->end(), id) == q.family->end() || wcscmp(name, L"Chrome_WidgetWin_1") || !IsWindowVisible(h) || GetWindow(h, GW_OWNER) || !(GetWindowLong(h, GWL_STYLE) & WS_THICKFRAME) || !GetWindowRect(h, &r)) return TRUE;
    if (const LONG a = (r.right - r.left) * (r.bottom - r.top); a > q.area) q.area = a, q.best = h;
    return TRUE;
  }, LPARAM(&search));
  return search.best;
}

static DWORD startNova() {
  std::wstring line = L"\"" + options.nova + L"\"";
  if (!options.data.empty()) line += L" \"--nova-user-data=" + options.data + L"\"";
  for (auto& a : options.pass) line += L" \"" + a + L"\"";
  STARTUPINFO s{sizeof s};
  PROCESS_INFORMATION p{};
  if (!CreateProcess(options.nova.c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &s, &p)) return 0;
  CloseHandle(p.hThread), CloseHandle(p.hProcess);
  return p.dwProcessId;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  winrt::init_apartment(winrt::apartment_type::single_threaded);
  int count = 0;
  LPWSTR* args = CommandLineToArgvW(GetCommandLineW(), &count);
  for (int i = 1; i < count; i++) {
    std::wstring a = args[i], v;
    if (const auto eq = a.find(L'='); a.starts_with(L"--") && eq != std::wstring::npos) v = a.substr(eq + 1), a = a.substr(0, eq);
    if (a == L"--nova") options.nova = v;
    else if (a == L"--data") options.data = v;
    else if (a == L"--engine") options.engine = DWORD(_wtoi(v.c_str()));
    else if (a == L"--stats") options.stats = v;
    else if (a == L"--light") options.dark = false;
    else if (a == L"--slow") options.slow = true;
    else if (a == L"--simple") options.simple = true;
    else if (a == L"--everything") options.everything = true; // draws also when nothing changed under the glass
    else options.pass.push_back(args[i]);
  }
  LocalFree(args);
  if (!options.stats.empty()) logFile = _wfsopen(options.stats.c_str(), L"w", _SH_DENYNO);
  const DWORD root = options.engine ? options.engine : startNova();
  if (!root) return 1;
  for (int i = 0; i < 400 && !overlay.browser; i++) Sleep(100), overlay.browser = findBrowser(root);
  if (!overlay.browser) return say("no browser"), 1;

  WNDCLASSEX c{sizeof c};
  c.hInstance = instance, c.hCursor = LoadCursor(nullptr, IDC_ARROW);
  c.lpfnWndProc = glassProcedure, c.lpszClassName = L"NovaGlass";
  RegisterClassEx(&c);
  c.lpfnWndProc = inputProcedure, c.lpszClassName = L"NovaGlassInput", c.style = CS_DBLCLKS;
  RegisterClassEx(&c);
  c.lpfnWndProc = fieldProcedure, c.lpszClassName = L"NovaField", c.style = 0;
  RegisterClassEx(&c);
  const DWORD common = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED;
  // Owned by the browser's window: Windows keeps them above it and hides them with it.
  // The glass lets the mouse through; an invisible window with the shape of the capsule takes it.
  overlay.glassWindow = CreateWindowEx(common | WS_EX_TRANSPARENT | WS_EX_NOREDIRECTIONBITMAP, L"NovaGlass", L"", WS_POPUP, 0, 0, 10, 10, overlay.browser, nullptr, instance, nullptr);
  overlay.inputWindow = CreateWindowEx(common, L"NovaGlassInput", L"", WS_POPUP, 0, 0, 10, 10, overlay.browser, nullptr, instance, nullptr);
  overlay.field = CreateWindowEx(WS_EX_TOOLWINDOW | WS_EX_LAYERED, L"NovaField", L"Dirección", WS_POPUP, 0, 0, 10, 10, overlay.browser, nullptr, instance, nullptr);
  overlay.edit = CreateWindowEx(0, L"EDIT", L"", WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL, 0, 0, 10, 10, overlay.field, nullptr, instance, nullptr);
  if (!overlay.glassWindow || !overlay.inputWindow || !overlay.edit) return say("windows: %u", GetLastError()), 1;
  SetLayeredWindowAttributes(overlay.inputWindow, 0, 1, LWA_ALPHA);
  SetLayeredWindowAttributes(overlay.field, 0, 1, LWA_ALPHA);
  editProcedure = WNDPROC(SetWindowLongPtr(overlay.edit, GWLP_WNDPROC, LONG_PTR(keysOfEdit)));
  try {
    overlay.create();
  } catch (winrt::hresult_error const& e) {
    say("start: 0x%08X %ls", unsigned(e.code()), e.message().c_str());
    return 1;
  }
  DWORD id;
  const DWORD thread = GetWindowThreadProcessId(overlay.browser, &id);
  for (auto [from, to] : {std::pair{EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE}, {EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_NAMECHANGE}, {EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND}})
    SetWinEventHook(from, to, nullptr, changed, id, thread, WINEVENT_OUTOFCONTEXT);
  SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, nullptr, changed, 0, 0, WINEVENT_OUTOFCONTEXT);
  overlay.keys(GetForegroundWindow() == overlay.browser);
  overlay.follow();
  overlay.hideBar();
  say("ready");
  if (logFile) SetTimer(overlay.glassWindow, 1, 1000, nullptr);
  MSG message;
  while (GetMessage(&message, nullptr, 0, 0)) TranslateMessage(&message), DispatchMessage(&message);
  return 0;
}

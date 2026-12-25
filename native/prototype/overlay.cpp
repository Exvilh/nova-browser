// Prototype: the same glass, over a browser that is another program (NOVA's engine, Helium).
// A small window owned by the browser's follows it, and refracts what Windows captures of it.
// The browser is not touched: no code goes into it, and it is driven with the messages that
// Windows has for the extra keys of a keyboard (WM_APPCOMMAND).
#include "renderer.h"
#include <tlhelp32.h>
#include <windows.graphics.capture.interop.h>

struct Options {
  std::wstring nova, data, stats;
  std::vector<std::wstring> pass; // what goes to NOVA
  DWORD engine = 0;               // a browser that is already open
  bool dark = true, slow = false, everything = false, simple = false;
} options;

enum class Part { None, Back, Forward, Title, New };

struct Overlay {
  HWND browser = nullptr, glassWindow = nullptr, inputWindow = nullptr;
  float scale = 1;
  RECT frame{}, capsule{}, region{}; // on the screen; the frame is what is captured
  RECT input{};                      // the capsule and the top edge, where the engine's own bar would come out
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
  Part pressed = Part::None;

  /// Where the glass goes, from where the browser is.
  void measure() {
    check_hresult(DwmGetWindowAttribute(browser, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof frame));
    scale = GetDpiForWindow(browser) / 96.f;
    const LONG width = frame.right - frame.left;
    const LONG w = std::min(LONG(560 * scale), width * 6 / 10), h = LONG(44 * scale), m = LONG(26 * scale);
    const LONG x = frame.left + (width - w) / 2, y = frame.top + LONG(16 * scale);
    capsule = {x, y, x + w, y + h};
    region = {x - m, y - m, x + w + m, y + h + m};
    input = {frame.left, frame.top, frame.right, capsule.bottom};
  }

  /// The engine puts its bar away when the mouse tells it to, and it may be elsewhere.
  void hideBar() {
    KillTimer(glassWindow, 4);
    POINT p;
    RECT c;
    if (GetCursorPos(&p) && !PtInRect(&frame, p) && GetClientRect(browser, &c)) PostMessage(browser, WM_MOUSEMOVE, 0, MAKELPARAM(c.right / 2, c.bottom - 2));
  }

  bool fullscreen() const {
    MONITORINFO m{sizeof m};
    GetMonitorInfo(MonitorFromWindow(browser, MONITOR_DEFAULTTONEAREST), &m);
    RECT r;
    GetWindowRect(browser, &r);
    return !IsZoomed(browser) && r.left <= m.rcMonitor.left && r.top <= m.rcMonitor.top && r.right >= m.rcMonitor.right && r.bottom >= m.rcMonitor.bottom;
  }

  void follow() {
    const bool show = IsWindowVisible(browser) && !IsIconic(browser) && !fullscreen();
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
    if (d) d = DeferWindowPos(d, inputWindow, nullptr, input.left, input.top, input.right - input.left, input.bottom - input.top, flags);
    if (d) EndDeferWindowPos(d);
    shown = show;
  }

  void resize() {
    const float w = float(region.right - region.left), h = float(region.bottom - region.top);
    renderer.resize(UINT(w), UINT(h));
    Params& p = renderer.base;
    p.size[0] = w, p.size[1] = h, p.centre[0] = w / 2, p.centre[1] = h / 2;
    p.half[0] = (capsule.right - capsule.left) / 2.f, p.half[1] = (capsule.bottom - capsule.top) / 2.f;
    p.radius = p.half[1], p.scale = scale, p.dark = toneShown;
    if (!glass) return;
    glass.Size({w, h});
    const LONG x = capsule.left - input.left, y = capsule.top - input.top, cw = capsule.right - capsule.left, ch = capsule.bottom - capsule.top;
    HRGN shape = CreateRoundRectRgn(x, y, x + cw + 1, y + ch + 1, ch, ch), edge = CreateRectRgn(0, 0, input.right - input.left, LONG(8 * scale));
    CombineRgn(shape, shape, edge, RGN_OR);
    DeleteObject(edge);
    SetWindowRgn(inputWindow, shape, FALSE); // Windows keeps it
    for (int i = 0; i < 2; i++) drawLabel(label[i], i == 1);
  }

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

  Part at(LONG x, LONG y) const {
    const LONG w = capsule.right - capsule.left, h = capsule.bottom - capsule.top;
    if (y < capsule.top - input.top) return Part::Title; // the edge moves the window too
    x -= capsule.left - input.left;
    return x < h ? Part::Back : x < h * 2 ? Part::Forward : x > w - h ? Part::New : Part::Title;
  }

  void drawLabel(wuc::SpriteVisual const& visual, bool light) {
    const float w = float(capsule.right - capsule.left), h = float(capsule.bottom - capsule.top);
    auto surface = drawing.CreateDrawingSurface({w, h}, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, dx::DirectXAlphaMode::Premultiplied);
    auto interop = surface.as<ABI_UC::ICompositionDrawingSurfaceInterop>();
    com_ptr<ID2D1DeviceContext> c;
    POINT o{};
    check_hresult(interop->BeginDraw(nullptr, IID_PPV_ARGS(c.put()), &o));
    c->Clear(D2D1::ColorF(0, 0));
    c->SetTransform(D2D1::Matrix3x2F::Translation(float(o.x), float(o.y)));
    c->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
    com_ptr<ID2D1SolidColorBrush> brush;
    check_hresult(c->CreateSolidColorBrush(light ? D2D1::ColorF(0.97f, 0.98f, 1.f) : D2D1::ColorF(0.07f, 0.08f, 0.10f), brush.put()));
    com_ptr<IDWriteTextFormat> format;
    check_hresult(write->CreateTextFormat(L"Segoe UI Variable Text", nullptr, DWRITE_FONT_WEIGHT_SEMI_BOLD, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, 14 * scale, L"", format.put()));
    format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
    format->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
    format->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
    DWRITE_TRIMMING trim{DWRITE_TRIMMING_GRANULARITY_CHARACTER};
    com_ptr<IDWriteInlineObject> dots;
    check_hresult(write->CreateEllipsisTrimmingSign(format.get(), dots.put()));
    format->SetTrimming(&trim, dots.get());
    c->DrawText(title.c_str(), UINT32(title.size()), format.get(), D2D1::RectF(h * 2, 0, w - h * 2, h), brush.get(), D2D1_DRAW_TEXT_OPTIONS_CLIP);
    com_ptr<ID2D1Factory> factory;
    d2d->GetFactory(factory.put());
    com_ptr<ID2D1StrokeStyle> round;
    check_hresult(factory->CreateStrokeStyle(D2D1::StrokeStyleProperties(D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND), nullptr, 0, round.put()));
    const auto line = [&](float x0, float y0, float x1, float y1) { c->DrawLine({x0, y0}, {x1, y1}, brush.get(), 1.8f * scale, round.get()); };
    const float y = h / 2, a = 6 * scale, b = 3 * scale;
    line(h * 0.55f + b, y - a, h * 0.55f - b, y), line(h * 0.55f - b, y, h * 0.55f + b, y + a);
    line(h * 1.4f - b, y - a, h * 1.4f + b, y), line(h * 1.4f + b, y, h * 1.4f - b, y + a);
    line(w - h * 0.55f - a, y, w - h * 0.55f + a, y), line(w - h * 0.55f, y - a, w - h * 0.55f, y + a);
    check_hresult(interop->EndDraw());
    visual.Size({w, h});
    visual.Offset({float(capsule.left - region.left), float(capsule.top - region.top), 0});
    visual.Brush(compositor.CreateSurfaceBrush(surface));
  }

  void rename() {
    wchar_t text[300]{};
    GetWindowText(browser, text, 300);
    std::wstring t = text;
    for (const auto* end : {L" - Helium", L" - NOVA", L" - Chromium"}) if (t.ends_with(end)) t.resize(t.size() - wcslen(end));
    if (t == title) return;
    title = t;
    SetTimer(glassWindow, 4, 500, nullptr); // another tab, perhaps with the keyboard in the bar
    std::scoped_lock l(lock);
    if (glass) for (int i = 0; i < 2; i++) drawLabel(label[i], i == 1);
  }

  void press(Part p) {
    const auto command = [this](short c) { PostMessage(browser, WM_APPCOMMAND, WPARAM(browser), MAKELPARAM(0, c)); };
    if (p == Part::Back) command(APPCOMMAND_BROWSER_BACKWARD);
    if (p == Part::Forward) command(APPCOMMAND_BROWSER_FORWARD);
    if (p == Part::New) command(APPCOMMAND_NEW);
    say("press %d", int(p));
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
    auto dxgi = renderer.device.as<IDXGIDevice>();
    check_hresult(D2D1CreateDevice(dxgi.get(), nullptr, d2d.put()));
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
    case WM_TIMER:
      if (w == 1) overlay.second();
      if (w == 2) overlay.readTone();
      if (w == 3) overlay.stepTone();
      if (w == 4) overlay.hideBar();
      return 0;
    case WM_DESTROY:
      if (overlay.session) overlay.session.Close(), overlay.pool.Close();
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProc(h, m, w, l);
}

static LRESULT CALLBACK inputProcedure(HWND h, UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
    case WM_LBUTTONDOWN:
      overlay.pressed = overlay.at(GET_X_LPARAM(l), GET_Y_LPARAM(l));
      if (overlay.pressed == Part::Title) { // the browser moves itself, so that Snap is Windows' own
        POINT p;
        GetCursorPos(&p);
        ReleaseCapture();
        SetForegroundWindow(overlay.browser);
        PostMessage(overlay.browser, WM_NCLBUTTONDOWN, HTCAPTION, MAKELPARAM(p.x, p.y));
      }
      return 0;
    case WM_LBUTTONUP:
      if (overlay.pressed == overlay.at(GET_X_LPARAM(l), GET_Y_LPARAM(l))) overlay.press(overlay.pressed);
      overlay.pressed = Part::None;
      return 0;
    case WM_MOUSEWHEEL:
      PostMessage(overlay.browser, m, w, l);
      return 0;
  }
  return DefWindowProc(h, m, w, l);
}

static void CALLBACK changed(HWINEVENTHOOK, DWORD event, HWND h, LONG object, LONG child, DWORD, DWORD) {
  if (h != overlay.browser || object != OBJID_WINDOW || child != CHILDID_SELF) return;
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
  c.lpfnWndProc = inputProcedure, c.lpszClassName = L"NovaGlassInput";
  RegisterClassEx(&c);
  const DWORD common = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED;
  // Owned by the browser's window: Windows keeps them above it and hides them with it.
  // The glass lets the mouse through; an invisible window with the shape of the capsule takes it.
  overlay.glassWindow = CreateWindowEx(common | WS_EX_TRANSPARENT | WS_EX_NOREDIRECTIONBITMAP, L"NovaGlass", L"", WS_POPUP, 0, 0, 10, 10, overlay.browser, nullptr, instance, nullptr);
  overlay.inputWindow = CreateWindowEx(common, L"NovaGlassInput", L"", WS_POPUP, 0, 0, 10, 10, overlay.browser, nullptr, instance, nullptr);
  if (!overlay.glassWindow || !overlay.inputWindow) return say("windows: %u", GetLastError()), 1;
  SetLayeredWindowAttributes(overlay.inputWindow, 0, 1, LWA_ALPHA);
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
  overlay.follow();
  overlay.hideBar();
  say("ready");
  if (logFile) SetTimer(overlay.glassWindow, 1, 1000, nullptr);
  MSG message;
  while (GetMessage(&message, nullptr, 0, 0)) TranslateMessage(&message), DispatchMessage(&message);
  return 0;
}

// Prototype: a real web page in WebView2, and over it a capsule of glass that refracts
// the page live. Everything is drawn by Windows' compositor, except the glass, which is
// a Direct3D shader fed with the piece of the page that lies under it.
#include <windows.h>
#include <windowsx.h>
#include <d2d1_1.h>
#include <d3d11_4.h>
#include <dwmapi.h>
#include <dwrite.h>
#include <dxgi1_3.h>
#include <shellapi.h>
#include <shellscalingapi.h>
#include <wrl.h>
#include <DispatcherQueue.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <windows.ui.composition.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.System.Power.h>
#include <winrt/Windows.UI.Composition.h>
#include <winrt/Windows.UI.Composition.Desktop.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <vector>
#include <WebView2.h>
#include <WebView2EnvironmentOptions.h>
#include "Blur.h"
#include "Fullscreen.h"
#include "Glass.h"

namespace wuc = winrt::Windows::UI::Composition;
namespace wgc = winrt::Windows::Graphics::Capture;
namespace dx = winrt::Windows::Graphics::DirectX;
namespace ABI_UC = ABI::Windows::UI::Composition;
using Microsoft::WRL::Callback;
using winrt::check_hresult;
using winrt::com_ptr;

// From Windows 11 24H2, and so not in this SDK: read from Windows' own metadata.
struct __declspec(uuid("67c0ea62-1f85-5061-925a-239be0ac09cb")) __declspec(novtable) ICaptureSession5 : ::IInspectable {
  virtual HRESULT __stdcall get_MinUpdateInterval(INT64* value) = 0;
  virtual HRESULT __stdcall put_MinUpdateInterval(INT64 value) = 0;
};

enum class Mode { Live, Full, Simple, Off }; // Full captures the whole page, to compare

struct Options {
  std::vector<std::wstring> urls;
  std::wstring data, stats, browserArgs, extension;
  Mode mode = Mode::Live;
  bool dark = true, forced = false, suspend = false, slow = false, extensions = false;
  int width = 1360, height = 860;
} options;

static FILE* logFile;
template <class... A> void say(const char* format, A... args) {
  if (!logFile) return;
  fprintf(logFile, format, args...);
  fputc('\n', logFile);
  fflush(logFile);
}

struct Params {
  float size[2], centre[2], half[2], radius, scale, uvOffset[2], uvScale[2], blurStep[2], dark, live;
};
static_assert(sizeof(Params) == 64);

/// Draws the glass. Called from the thread that brings the frames of the page.
struct Renderer {
  com_ptr<ID3D11Device> device;
  com_ptr<ID3D11DeviceContext> context;
  com_ptr<IDXGISwapChain1> chain;
  com_ptr<ID3D11VertexShader> vertex;
  com_ptr<ID3D11PixelShader> blur, glass;
  com_ptr<ID3D11Buffer> buffer;
  com_ptr<ID3D11SamplerState> sampler;
  com_ptr<ID3D11Texture2D> soft[2];
  com_ptr<ID3D11RenderTargetView> softTarget[2];
  com_ptr<ID3D11ShaderResourceView> softView[2];
  com_ptr<ID3D11Texture2D> tiny, readable; // the page in 1 pixel: how light it is
  com_ptr<ID3D11ShaderResourceView> tinyView;
  com_ptr<ID3D11Query> disjoint, begin, end;
  bool software = false, timing = false;
  UINT width = 0, height = 0;
  Params base{};
  double gpuMs = 0;
  int drawn = 0, timed = 0;

  void create() {
    UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    if (FAILED(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, flags, nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, context.put()))) {
      software = true;
      check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, flags, nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, context.put()));
    }
    device.as<ID3D11Multithread>()->SetMultithreadProtected(TRUE);
    check_hresult(device->CreateVertexShader(kFullscreen, sizeof kFullscreen, nullptr, vertex.put()));
    check_hresult(device->CreatePixelShader(kBlur, sizeof kBlur, nullptr, blur.put()));
    check_hresult(device->CreatePixelShader(kGlass, sizeof kGlass, nullptr, glass.put()));
    CD3D11_BUFFER_DESC b(sizeof(Params), D3D11_BIND_CONSTANT_BUFFER);
    check_hresult(device->CreateBuffer(&b, nullptr, buffer.put()));
    CD3D11_SAMPLER_DESC s(D3D11_DEFAULT);
    check_hresult(device->CreateSamplerState(&s, sampler.put()));
    CD3D11_QUERY_DESC q(D3D11_QUERY_TIMESTAMP_DISJOINT);
    check_hresult(device->CreateQuery(&q, disjoint.put()));
    q.Query = D3D11_QUERY_TIMESTAMP;
    check_hresult(device->CreateQuery(&q, begin.put()));
    check_hresult(device->CreateQuery(&q, end.put()));
  }

  void resize(UINT w, UINT h) {
    if (w == width && h == height) return;
    width = w, height = h;
    if (!chain) {
      com_ptr<IDXGIFactory2> factory;
      check_hresult(CreateDXGIFactory2(0, IID_PPV_ARGS(factory.put())));
      DXGI_SWAP_CHAIN_DESC1 d{};
      d.Width = w, d.Height = h, d.Format = DXGI_FORMAT_B8G8R8A8_UNORM, d.SampleDesc.Count = 1;
      d.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT, d.BufferCount = 2;
      d.SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, d.AlphaMode = DXGI_ALPHA_MODE_PREMULTIPLIED;
      check_hresult(factory->CreateSwapChainForComposition(device.get(), &d, nullptr, chain.put()));
    } else {
      context->ClearState();
      check_hresult(chain->ResizeBuffers(0, w, h, DXGI_FORMAT_UNKNOWN, 0));
    }
    for (int i = 0; i < 2; i++) {
      soft[i] = nullptr, softTarget[i] = nullptr, softView[i] = nullptr;
      CD3D11_TEXTURE2D_DESC t(DXGI_FORMAT_B8G8R8A8_UNORM, std::max(1u, w / 4), std::max(1u, h / 4), 1, 1, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE);
      check_hresult(device->CreateTexture2D(&t, nullptr, soft[i].put()));
      check_hresult(device->CreateRenderTargetView(soft[i].get(), nullptr, softTarget[i].put()));
      check_hresult(device->CreateShaderResourceView(soft[i].get(), nullptr, softView[i].put()));
    }
    tiny = nullptr, tinyView = nullptr;
    CD3D11_TEXTURE2D_DESC t(DXGI_FORMAT_B8G8R8A8_UNORM, std::max(1u, w / 4), std::max(1u, h / 4), 1, 0, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE, D3D11_USAGE_DEFAULT, 0, 1, 0, D3D11_RESOURCE_MISC_GENERATE_MIPS);
    check_hresult(device->CreateTexture2D(&t, nullptr, tiny.put()));
    check_hresult(device->CreateShaderResourceView(tiny.get(), nullptr, tinyView.put()));
    if (!readable) {
      CD3D11_TEXTURE2D_DESC r(DXGI_FORMAT_B8G8R8A8_UNORM, 1, 1, 1, 1, 0, D3D11_USAGE_STAGING, D3D11_CPU_ACCESS_READ);
      check_hresult(device->CreateTexture2D(&r, nullptr, readable.put()));
    }
  }

  /// How light the page is under the glass, from 0 to 1.
  float brightness() {
    D3D11_TEXTURE2D_DESC d;
    tiny->GetDesc(&d);
    context->CopySubresourceRegion(tiny.get(), 0, 0, 0, 0, soft[1].get(), 0, nullptr);
    context->GenerateMips(tinyView.get());
    context->CopySubresourceRegion(readable.get(), 0, 0, 0, 0, tiny.get(), d.MipLevels - 1, nullptr);
    D3D11_MAPPED_SUBRESOURCE m;
    check_hresult(context->Map(readable.get(), 0, D3D11_MAP_READ, 0, &m));
    const auto* c = static_cast<const BYTE*>(m.pData);
    const float l = (0.0722f * c[0] + 0.7152f * c[1] + 0.2126f * c[2]) / 255;
    context->Unmap(readable.get(), 0);
    return l;
  }

  void pass(ID3D11PixelShader* shader, ID3D11RenderTargetView* target, UINT w, UINT h, ID3D11ShaderResourceView* a, ID3D11ShaderResourceView* b, const Params& p) {
    context->UpdateSubresource(buffer.get(), 0, nullptr, &p, 0, 0);
    ID3D11ShaderResourceView* none[2]{};
    context->PSSetShaderResources(0, 2, none);
    context->OMSetRenderTargets(1, &target, nullptr);
    CD3D11_VIEWPORT v(0.f, 0.f, float(w), float(h));
    context->RSSetViewports(1, &v);
    context->PSSetShader(shader, nullptr, 0);
    ID3D11ShaderResourceView* views[2]{a, b};
    context->PSSetShaderResources(0, 2, views);
    context->Draw(3, 0);
  }

  /// `source` is the page, or null for the simple glass. `offset` and `extent` say
  /// which part of it corresponds to the picture, from 0 to 1.
  void draw(ID3D11Texture2D* source, const float offset[2], const float extent[2]) {
    if (!chain) return;
    readTimer();
    const bool measure = !timing;
    if (measure) context->Begin(disjoint.get()), context->End(begin.get());
    context->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
    context->VSSetShader(vertex.get(), nullptr, 0);
    ID3D11Buffer* b = buffer.get();
    context->PSSetConstantBuffers(0, 1, &b);
    ID3D11SamplerState* s = sampler.get();
    context->PSSetSamplers(0, 1, &s);
    Params p = base;
    p.live = source ? 1.f : 0.f;
    com_ptr<ID3D11ShaderResourceView> view;
    if (source) {
      check_hresult(device->CreateShaderResourceView(source, nullptr, view.put()));
      const UINT w = std::max(1u, width / 4), h = std::max(1u, height / 4);
      Params q = p;
      std::copy_n(offset, 2, q.uvOffset), std::copy_n(extent, 2, q.uvScale);
      q.blurStep[0] = extent[0] / w, q.blurStep[1] = 0;
      pass(blur.get(), softTarget[0].get(), w, h, view.get(), nullptr, q);
      q.uvOffset[0] = q.uvOffset[1] = 0, q.uvScale[0] = q.uvScale[1] = 1;
      q.blurStep[0] = 0, q.blurStep[1] = 1.f / h;
      pass(blur.get(), softTarget[1].get(), w, h, softView[0].get(), nullptr, q);
      std::copy_n(offset, 2, p.uvOffset), std::copy_n(extent, 2, p.uvScale);
    }
    com_ptr<ID3D11Texture2D> back;
    check_hresult(chain->GetBuffer(0, IID_PPV_ARGS(back.put())));
    com_ptr<ID3D11RenderTargetView> target;
    check_hresult(device->CreateRenderTargetView(back.get(), nullptr, target.put()));
    pass(glass.get(), target.get(), width, height, view.get(), source ? softView[1].get() : nullptr, p);
    if (measure) context->End(end.get()), context->End(disjoint.get()), timing = true;
    context->ClearState();
    check_hresult(chain->Present(0, 0));
    drawn++;
  }

  void readTimer() {
    if (!timing) return;
    D3D11_QUERY_DATA_TIMESTAMP_DISJOINT d;
    UINT64 a, b;
    if (context->GetData(disjoint.get(), &d, sizeof d, D3D11_ASYNC_GETDATA_DONOTFLUSH) != S_OK) return;
    if (context->GetData(begin.get(), &a, sizeof a, 0) == S_OK && context->GetData(end.get(), &b, sizeof b, 0) == S_OK && !d.Disjoint) {
      gpuMs += double(b - a) * 1000 / double(d.Frequency), timed++;
    }
    timing = false;
  }
};

struct Tab {
  wuc::ContainerVisual host{nullptr};
  com_ptr<ICoreWebView2CompositionController> composition;
  com_ptr<ICoreWebView2Controller> controller;
  com_ptr<ICoreWebView2> web;
};

struct App {
  HWND window = nullptr;
  float scale = 1;
  SIZE client{};
  RECT capsule{}, region{}; // region: the capsule and its shadow
  winrt::Windows::System::DispatcherQueueController queue{nullptr};
  wuc::Compositor compositor{nullptr};
  wuc::Desktop::DesktopWindowTarget target{nullptr};
  wuc::ContainerVisual root{nullptr}, pages{nullptr};
  wuc::SpriteVisual probe{nullptr}, glass{nullptr}, label[2]{nullptr, nullptr}; // the text, dark and light
  wuc::CompositionVisualSurface view{nullptr};
  wuc::CompositionGraphicsDevice drawing{nullptr};
  com_ptr<ID2D1Device> d2d;
  com_ptr<IDWriteFactory> write;
  Renderer renderer;
  std::mutex drawingGlass;
  dx::Direct3D11::IDirect3DDevice captureDevice{nullptr};
  wgc::GraphicsCaptureItem item{nullptr};
  wgc::Direct3D11CaptureFramePool pool{nullptr};
  wgc::GraphicsCaptureSession session{nullptr};
  winrt::Windows::Graphics::SizeInt32 poolSize{};
  com_ptr<ID3D11Texture2D> last;
  com_ptr<ICoreWebView2Environment3> environment;
  std::vector<std::unique_ptr<Tab>> tabs;
  std::wstring title = L"nova";
  HCURSOR cursor = LoadCursor(nullptr, IDC_ARROW);
  bool dragging = false, tracking = false, moved = false;
  POINT grab{}, position{};
  int arrived = 0;
  std::atomic<bool> night{true}; // what the glass is turning into
  ULONGLONG toneRead = 0;
  float toneShown = 1;

  Tab* active() { return tabs.empty() ? nullptr : tabs[0].get(); }

  Mode decide() {
    if (options.forced || options.mode != Mode::Live) return options.mode;
    // Windows' own switches: transparency off, energy saver, or no real graphics card.
    if (renderer.software) return Mode::Simple;
    if (!winrt::Windows::UI::ViewManagement::UISettings().AdvancedEffectsEnabled()) return Mode::Simple;
    if (winrt::Windows::System::Power::PowerManager::EnergySaverStatus() == winrt::Windows::System::Power::EnergySaverStatus::On) return Mode::Simple;
    if (!wgc::GraphicsCaptureSession::IsSupported()) return Mode::Simple;
    return Mode::Live;
  }

  void place() {
    RECT r;
    GetClientRect(window, &r);
    client = {std::max(1L, r.right), std::max(1L, r.bottom)};
    const LONG w = std::min(LONG(560 * scale), client.cx * 6 / 10), h = LONG(44 * scale), m = LONG(26 * scale);
    if (!moved) position = {(client.cx - w) / 2, LONG(16 * scale)};
    position.x = std::clamp(position.x, 0L, std::max(0L, client.cx - w));
    position.y = std::clamp(position.y, 0L, std::max(0L, client.cy - h));
    capsule = {position.x, position.y, position.x + w, position.y + h};
    region = {capsule.left - m, capsule.top - m, capsule.right + m, capsule.bottom + m};
  }

  void layout() {
    place();
    const float w = float(region.right - region.left), h = float(region.bottom - region.top);
    pages.Size({float(client.cx), float(client.cy)});
    for (auto& t : tabs) {
      t->host.Size(pages.Size());
      if (t->controller) t->controller->put_Bounds({0, 0, client.cx, client.cy});
    }
    if (options.mode == Mode::Off) return;
    std::scoped_lock lock(drawingGlass);
    renderer.resize(UINT(w), UINT(h));
    Params& p = renderer.base;
    p.size[0] = w, p.size[1] = h, p.centre[0] = w / 2, p.centre[1] = h / 2;
    p.half[0] = (capsule.right - capsule.left) / 2.f, p.half[1] = (capsule.bottom - capsule.top) / 2.f;
    p.radius = p.half[1], p.scale = scale, p.dark = toneShown;
    glass.Size({w, h});
    glass.Offset({float(region.left), float(region.top), 0});
    for (auto& l : label) l.Offset({float(capsule.left), float(capsule.top), 0});
    if (options.mode == Mode::Live) {
      view.SourceOffset({float(region.left), float(region.top)});
      view.SourceSize({w, h});
      probe.Size({w, h});
    }
    redraw();
  }

  /// With the last picture of the page: the capsule moved and the page did not.
  void redraw() {
    float offset[2]{0, 0}, extent[2]{1, 1};
    if (options.mode == Mode::Full && last) {
      D3D11_TEXTURE2D_DESC d;
      last->GetDesc(&d);
      offset[0] = float(region.left) / d.Width, offset[1] = float(region.top) / d.Height;
      extent[0] = renderer.base.size[0] / d.Width, extent[1] = renderer.base.size[1] / d.Height;
    }
    if (options.mode == Mode::Simple || last) renderer.draw(last.get(), offset, extent);
    if (!last || options.mode == Mode::Simple) return;
    // Reading back costs a wait, so it is done now and then, and once more at the end.
    const auto now = GetTickCount64();
    if (now - toneRead < 120) { PostMessage(window, WM_APP, 1, 0); return; }
    toneRead = now;
    const float l = renderer.brightness();
    // The two limits are apart, so that a page in between does not make it blink.
    if (night ? l > 0.60f : l < 0.42f) night = !night, PostMessage(window, WM_APP, 0, 0);
  }

  void readToneLater() { SetTimer(window, 2, 150, nullptr); }
  void readTone() {
    KillTimer(window, 2);
    std::scoped_lock lock(drawingGlass);
    toneRead = 0;
    redraw();
  }
  void changeTone() {
    SetTimer(window, 3, 15, nullptr);
    fadeLabels();
  }
  void stepTone() {
    std::scoped_lock lock(drawingGlass);
    const float goal = night ? 1.f : 0.f;
    toneShown += std::clamp(goal - toneShown, -0.09f, 0.09f);
    renderer.base.dark = toneShown;
    if (toneShown == goal) KillTimer(window, 3);
    redraw();
  }
  void fadeLabels() {
    for (int i = 0; i < 2; i++) {
      auto a = compositor.CreateScalarKeyFrameAnimation();
      a.InsertKeyFrame(1, (i == 1) == night ? 1.f : 0.f);
      a.Duration(std::chrono::milliseconds(180));
      label[i].StartAnimation(L"Opacity", a);
    }
  }

  void frame(wgc::Direct3D11CaptureFramePool const& from) {
    wgc::Direct3D11CaptureFrame frame{nullptr};
    while (auto next = from.TryGetNextFrame()) { // only the newest matters
      if (frame) frame.Close();
      frame = next;
      arrived++;
    }
    if (!frame) return;
    com_ptr<ID3D11Texture2D> texture;
    auto access = frame.Surface().as<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
    check_hresult(access->GetInterface(IID_PPV_ARGS(texture.put())));
    const auto size = frame.ContentSize();
    {
      std::scoped_lock lock(drawingGlass);
      last = texture;
      redraw();
    }
    frame.Close();
    if (size != poolSize && size.Width > 0 && size.Height > 0) {
      poolSize = size;
      from.Recreate(captureDevice, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size);
    }
  }

  void capture() {
    wuc::Visual source = options.mode == Mode::Full ? wuc::Visual(pages) : wuc::Visual(probe);
    item = wgc::GraphicsCaptureItem::CreateFromVisual(source);
    poolSize = item.Size();
    say("capturing %dx%d", poolSize.Width, poolSize.Height);
    pool = wgc::Direct3D11CaptureFramePool::CreateFreeThreaded(captureDevice, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, poolSize);
    pool.FrameArrived([this](auto const& p, auto const&) {
      try { frame(p); } catch (winrt::hresult_error const& e) { say("frame: 0x%08X", unsigned(e.code())); }
    });
    session = pool.CreateCaptureSession(item);
    session.IsCursorCaptureEnabled(false);
    try { session.IsBorderRequired(false); } catch (winrt::hresult_error const& e) { say("border: 0x%08X", unsigned(e.code())); }
    // Without this the glass follows the page at 60 frames per second, whatever the screen has.
    com_ptr<ICaptureSession5> fast;
    if (!options.slow && SUCCEEDED(winrt::get_unknown(session)->QueryInterface(__uuidof(ICaptureSession5), fast.put_void()))) say("fast: 0x%08X", unsigned(fast->put_MinUpdateInterval(10000))); // 1 ms
    session.StartCapture();
  }

  void drawLabels() {
    if (options.mode == Mode::Off) return;
    for (int i = 0; i < 2; i++) drawLabel(label[i], i == 1);
  }

  void drawLabel(wuc::SpriteVisual const& visual, bool light) {
    const float w = float(capsule.right - capsule.left), h = float(capsule.bottom - capsule.top);
    auto surface = drawing.CreateDrawingSurface({w, h}, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, dx::DirectXAlphaMode::Premultiplied);
    auto interop = surface.as<ABI_UC::ICompositionDrawingSurfaceInterop>();
    com_ptr<ID2D1DeviceContext> c;
    POINT at{};
    check_hresult(interop->BeginDraw(nullptr, IID_PPV_ARGS(c.put()), &at));
    c->Clear(D2D1::ColorF(0, 0));
    c->SetTransform(D2D1::Matrix3x2F::Translation(float(at.x), float(at.y)));
    c->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
    com_ptr<ID2D1SolidColorBrush> brush;
    check_hresult(c->CreateSolidColorBrush(light ? D2D1::ColorF(0.97f, 0.98f, 1.f) : D2D1::ColorF(0.07f, 0.08f, 0.10f), brush.put()));
    com_ptr<IDWriteTextFormat> format;
    check_hresult(write->CreateTextFormat(L"Segoe UI Variable Text", nullptr, DWRITE_FONT_WEIGHT_SEMI_BOLD, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, 14 * scale, L"", format.put()));
    format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
    format->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
    format->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
    c->DrawText(title.c_str(), UINT32(title.size()), format.get(), D2D1::RectF(h, 0, w - h, h), brush.get(), D2D1_DRAW_TEXT_OPTIONS_CLIP);
    check_hresult(interop->EndDraw());
    visual.Size({w, h});
    visual.Brush(compositor.CreateSurfaceBrush(surface));
  }

  void createVisuals() {
    DispatcherQueueOptions o{sizeof o, DQTYPE_THREAD_CURRENT, DQTAT_COM_STA};
    check_hresult(CreateDispatcherQueueController(o, reinterpret_cast<ABI::Windows::System::IDispatcherQueueController**>(winrt::put_abi(queue))));
    compositor = wuc::Compositor();
    auto desktop = compositor.as<ABI_UC::Desktop::ICompositorDesktopInterop>();
    check_hresult(desktop->CreateDesktopWindowTarget(window, FALSE, reinterpret_cast<ABI_UC::Desktop::IDesktopWindowTarget**>(winrt::put_abi(target))));
    root = compositor.CreateContainerVisual();
    root.RelativeSizeAdjustment({1, 1});
    target.Root(root);
    pages = compositor.CreateContainerVisual();
    root.Children().InsertAtTop(pages);
    if (options.mode == Mode::Off) return;

    renderer.create();
    options.mode = decide();
    say("glass: %s", options.mode == Mode::Live ? "live" : options.mode == Mode::Full ? "full" : "simple");
    place();
    renderer.resize(UINT(region.right - region.left), UINT(region.bottom - region.top));
    auto interop = compositor.as<ABI_UC::ICompositorInterop>();
    wuc::ICompositionSurface surface{nullptr};
    check_hresult(interop->CreateCompositionSurfaceForSwapChain(renderer.chain.get(), reinterpret_cast<ABI_UC::ICompositionSurface**>(winrt::put_abi(surface))));
    glass = compositor.CreateSpriteVisual();
    glass.Brush(compositor.CreateSurfaceBrush(surface));
    for (auto& l : label) l = compositor.CreateSpriteVisual();
    night = options.dark, toneShown = night ? 1.f : 0.f;
    label[night ? 0 : 1].Opacity(0);
    if (options.mode == Mode::Live) {
      // A window onto the page, as big as the glass. The page itself covers it.
      view = compositor.CreateVisualSurface();
      view.SourceVisual(pages);
      auto brush = compositor.CreateSurfaceBrush(view);
      brush.Stretch(wuc::CompositionStretch::Fill);
      probe = compositor.CreateSpriteVisual();
      probe.Brush(brush);
      root.Children().InsertAtBottom(probe);
    }
    root.Children().InsertAtTop(glass);
    for (auto& l : label) root.Children().InsertAtTop(l);

    check_hresult(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), reinterpret_cast<IUnknown**>(write.put())));
    auto dxgi = renderer.device.as<IDXGIDevice>();
    check_hresult(D2D1CreateDevice(dxgi.get(), nullptr, d2d.put()));
    check_hresult(interop->CreateGraphicsDevice(d2d.get(), reinterpret_cast<ABI_UC::ICompositionGraphicsDevice**>(winrt::put_abi(drawing))));
    winrt::com_ptr<::IInspectable> inspectable;
    check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(), inspectable.put()));
    captureDevice = inspectable.as<dx::Direct3D11::IDirect3DDevice>();
  }

  void createTab(size_t index) {
    check_hresult(environment->CreateCoreWebView2CompositionController(window, Callback<ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler>(
      [this, index](HRESULT hr, ICoreWebView2CompositionController* made) -> HRESULT {
        if (FAILED(hr)) return say("controller: 0x%08X", unsigned(hr)), hr;
        Tab& t = *tabs[index];
        t.composition.copy_from(made);
        t.controller = t.composition.as<ICoreWebView2Controller>();
        t.controller->get_CoreWebView2(t.web.put());
        t.composition->put_RootVisualTarget(t.host.as<::IUnknown>().get());
        t.controller->put_Bounds({0, 0, client.cx, client.cy});
        t.controller->put_IsVisible(index == 0);
        EventRegistrationToken token;
        if (index == 0) {
          t.composition->add_CursorChanged(Callback<ICoreWebView2CursorChangedEventHandler>([this](ICoreWebView2CompositionController* c, IUnknown*) -> HRESULT {
            c->get_Cursor(&cursor);
            return S_OK;
          }).Get(), &token);
          t.web->add_SourceChanged(Callback<ICoreWebView2SourceChangedEventHandler>([this](ICoreWebView2* w, ICoreWebView2SourceChangedEventArgs*) -> HRESULT {
            LPWSTR uri = nullptr;
            w->get_Source(&uri);
            showSite(uri ? uri : L"");
            CoTaskMemFree(uri);
            return S_OK;
          }).Get(), &token);
        }
        t.web->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>([this, index](ICoreWebView2* w, ICoreWebView2NavigationCompletedEventArgs* a) -> HRESULT {
          BOOL ok;
          a->get_IsSuccess(&ok);
          say("loaded %d ok=%d", int(index), ok);
          if (index && options.suspend) {
            com_ptr<ICoreWebView2_3> w3;
            if (SUCCEEDED(w->QueryInterface(w3.put()))) w3->TrySuspend(Callback<ICoreWebView2TrySuspendCompletedHandler>([index](HRESULT h, BOOL done) -> HRESULT {
              say("suspend %d: 0x%08X %d", int(index), unsigned(h), done);
              return S_OK;
            }).Get());
          }
          return S_OK;
        }).Get(), &token);
        t.web->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>([](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* a) -> HRESULT {
          COREWEBVIEW2_PROCESS_FAILED_KIND k;
          a->get_ProcessFailedKind(&k);
          say("process failed: %d", int(k));
          return S_OK;
        }).Get(), &token);
        if (index == 0 && !options.extension.empty()) addExtension(t);
        else t.web->Navigate(options.urls[index].c_str());
        if (index == 0 && (options.mode == Mode::Live || options.mode == Mode::Full)) try { capture(); } catch (winrt::hresult_error const& e) { say("capture: 0x%08X", unsigned(e.code())); }
        if (index + 1 < tabs.size()) createTab(index + 1);
        return S_OK;
      }).Get()));
  }

  void addExtension(Tab& t) {
    com_ptr<ICoreWebView2Profile> profile;
    check_hresult(t.web.as<ICoreWebView2_13>()->get_Profile(profile.put()));
    HRESULT hr = profile.as<ICoreWebView2Profile7>()->AddBrowserExtension(options.extension.c_str(), Callback<ICoreWebView2ProfileAddBrowserExtensionCompletedHandler>(
      [this, &t](HRESULT h, ICoreWebView2BrowserExtension* e) -> HRESULT {
        LPWSTR name = nullptr;
        if (e) e->get_Name(&name);
        say("extension: 0x%08X %ls", unsigned(h), name ? name : L"-");
        CoTaskMemFree(name);
        t.web->Navigate(options.urls[0].c_str());
        return S_OK;
      }).Get());
    if (FAILED(hr)) say("extension call: 0x%08X", unsigned(hr)), t.web->Navigate(options.urls[0].c_str());
  }

  void showSite(std::wstring uri) {
    const auto start = uri.find(L"://");
    if (start != std::wstring::npos) uri = uri.substr(start + 3);
    uri = uri.substr(0, uri.find_first_of(L"/?#"));
    if (uri.starts_with(L"www.")) uri = uri.substr(4);
    title = uri.empty() ? L"nova" : uri;
    drawLabels();
  }

  void start() {
    auto o = Microsoft::WRL::Make<CoreWebView2EnvironmentOptions>();
    if (!options.browserArgs.empty()) o->put_AdditionalBrowserArguments(options.browserArgs.c_str());
    if (options.extensions || !options.extension.empty()) {
      Microsoft::WRL::ComPtr<ICoreWebView2EnvironmentOptions6> o6;
      if (SUCCEEDED(o.As(&o6))) o6->put_AreBrowserExtensionsEnabled(TRUE);
    }
    for (size_t i = 0; i < options.urls.size(); i++) {
      auto t = std::make_unique<Tab>();
      t->host = compositor.CreateContainerVisual();
      t->host.Size({float(client.cx), float(client.cy)});
      t->host.IsVisible(i == 0);
      pages.Children().InsertAtTop(t->host);
      tabs.push_back(std::move(t));
    }
    check_hresult(CreateCoreWebView2EnvironmentWithOptions(nullptr, options.data.empty() ? nullptr : options.data.c_str(), o.Get(),
      Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([this](HRESULT hr, ICoreWebView2Environment* e) -> HRESULT {
        if (FAILED(hr)) return say("environment: 0x%08X", unsigned(hr)), hr;
        LPWSTR version = nullptr;
        e->get_BrowserVersionString(&version);
        say("runtime %ls", version);
        CoTaskMemFree(version);
        check_hresult(e->QueryInterface(environment.put()));
        createTab(0);
        return S_OK;
      }).Get()));
  }

  bool mouse(UINT message, WPARAM w, LPARAM l) {
    POINT p{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
    const bool wheel = message == WM_MOUSEWHEEL || message == WM_MOUSEHWHEEL;
    if (wheel) ScreenToClient(window, &p);
    if (dragging) {
      if (message == WM_MOUSEMOVE) moved = true, position = {p.x - grab.x, p.y - grab.y}, layout();
      if (message == WM_LBUTTONUP) dragging = false, ReleaseCapture();
      return true;
    }
    if (options.mode != Mode::Off && PtInRect(&capsule, p) && !wheel && message != WM_MOUSELEAVE) {
      if (message == WM_LBUTTONDOWN) dragging = true, grab = {p.x - capsule.left, p.y - capsule.top}, SetCapture(window);
      return true;
    }
    Tab* t = active();
    if (!t || !t->composition) return false;
    if (message == WM_MOUSEMOVE && !tracking) {
      TRACKMOUSEEVENT e{sizeof e, TME_LEAVE, window, 0};
      tracking = TrackMouseEvent(&e);
    }
    if (message == WM_MOUSELEAVE) tracking = false, p = {0, 0};
    if (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN || message == WM_MBUTTONDOWN) t->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    if (message == WM_LBUTTONDOWN) SetCapture(window);
    if (message == WM_LBUTTONUP) ReleaseCapture();
    DWORD data = wheel ? DWORD(GET_WHEEL_DELTA_WPARAM(w)) : message == WM_XBUTTONDOWN || message == WM_XBUTTONUP || message == WM_XBUTTONDBLCLK ? GET_XBUTTON_WPARAM(w) : 0;
    // The kinds of event have the numbers of Windows' messages.
    const HRESULT hr = t->composition->SendMouseInput(COREWEBVIEW2_MOUSE_EVENT_KIND(message), COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS(message == WM_MOUSELEAVE ? 0 : GET_KEYSTATE_WPARAM(w)), data, p);
    if (FAILED(hr)) say("mouse 0x%X: 0x%08X", message, unsigned(hr));
    return true;
  }

  void second() {
    std::scoped_lock lock(drawingGlass);
    say("fps captured=%d drawn=%d gpu_ms=%.3f", arrived, renderer.drawn, renderer.timed ? renderer.gpuMs / renderer.timed : 0.0);
    arrived = renderer.drawn = renderer.timed = 0, renderer.gpuMs = 0;
  }

  void stop() {
    if (session) session.Close();
    if (pool) pool.Close();
    for (auto& t : tabs) if (t->controller) t->controller->Close();
  }
} app;

static LRESULT CALLBACK procedure(HWND h, UINT m, WPARAM w, LPARAM l) {
  if ((m >= WM_MOUSEFIRST && m <= WM_MOUSELAST) || m == WM_MOUSELEAVE) {
    if (app.mouse(m, w, l)) return 0;
  }
  switch (m) {
    case WM_SETCURSOR:
      if (LOWORD(l) != HTCLIENT) break;
      SetCursor(app.cursor);
      return TRUE;
    case WM_SIZE:
      if (app.pages && w != SIZE_MINIMIZED) app.layout();
      if (app.active() && app.active()->controller) app.active()->controller->put_IsVisible(w != SIZE_MINIMIZED);
      return 0;
    case WM_MOVE:
      if (app.active() && app.active()->controller) app.active()->controller->NotifyParentWindowPositionChanged();
      break;
    case WM_SETFOCUS:
      if (app.active() && app.active()->controller) app.active()->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
      return 0;
    case WM_APP:
      if (w) app.readToneLater();
      else app.changeTone();
      return 0;
    case WM_TIMER:
      if (w == 1) app.second();
      if (w == 2) app.readTone();
      if (w == 3) app.stepTone();
      return 0;
    case WM_DESTROY:
      app.stop();
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProc(h, m, w, l);
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int show) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  winrt::init_apartment(winrt::apartment_type::single_threaded);
  int count = 0;
  LPWSTR* args = CommandLineToArgvW(GetCommandLineW(), &count);
  for (int i = 1; i < count; i++) {
    std::wstring a = args[i], v;
    if (const auto eq = a.find(L'='); a.starts_with(L"--") && eq != std::wstring::npos) v = a.substr(eq + 1), a = a.substr(0, eq);
    if (a == L"--data") options.data = v;
    else if (a == L"--stats") options.stats = v;
    else if (a == L"--browser-args") options.browserArgs = v;
    else if (a == L"--extension") options.extension = v;
    else if (a == L"--extensions") options.extensions = true; // those already installed
    else if (a == L"--light") options.dark = false;
    else if (a == L"--slow") options.slow = true;
    else if (a == L"--suspend") options.suspend = true;
    else if (a == L"--glass") options.forced = true, options.mode = v == L"off" ? Mode::Off : v == L"simple" ? Mode::Simple : v == L"full" ? Mode::Full : Mode::Live;
    else if (a == L"--size") swscanf_s(v.c_str(), L"%dx%d", &options.width, &options.height);
    else if (!a.starts_with(L"--")) options.urls.push_back(a);
  }
  LocalFree(args);
  if (options.urls.empty()) options.urls.push_back(L"https://es.wikipedia.org/wiki/Vidrio");
  if (!options.stats.empty()) logFile = _wfsopen(options.stats.c_str(), L"w", _SH_DENYNO);

  WNDCLASSEX c{sizeof c};
  c.lpfnWndProc = procedure, c.hInstance = instance, c.lpszClassName = L"NovaPrototype", c.hCursor = LoadCursor(nullptr, IDC_ARROW);
  c.style = CS_DBLCLKS;
  RegisterClassEx(&c);
  app.window = CreateWindowEx(WS_EX_NOREDIRECTIONBITMAP, c.lpszClassName, L"NOVA – prototipo", WS_OVERLAPPEDWINDOW, 60, 60, options.width, options.height, nullptr, nullptr, instance, nullptr);
  if (!app.window) return 1;
  app.scale = GetDpiForWindow(app.window) / 96.f;
  BOOL dark = options.dark;
  DwmSetWindowAttribute(app.window, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof dark);
  try {
    app.createVisuals();
    app.layout();
    app.drawLabels();
    ShowWindow(app.window, show);
    app.start();
  } catch (winrt::hresult_error const& e) {
    say("start: 0x%08X %ls", unsigned(e.code()), e.message().c_str());
    return 1;
  }
  if (logFile) SetTimer(app.window, 1, 1000, nullptr);
  MSG message;
  while (GetMessage(&message, nullptr, 0, 0)) TranslateMessage(&message), DispatchMessage(&message);
  return 0;
}

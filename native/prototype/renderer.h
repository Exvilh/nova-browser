// What both prototypes share: the shader that draws the glass, fed with a picture of the page.
#pragma once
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
#include <winrt/Windows.Foundation.Collections.h>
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
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>
#include "Blur.h"
#include "Fullscreen.h"
#include "Glass.h"

namespace wuc = winrt::Windows::UI::Composition;
namespace wgc = winrt::Windows::Graphics::Capture;
namespace dx = winrt::Windows::Graphics::DirectX;
namespace ABI_UC = ABI::Windows::UI::Composition;
using winrt::check_hresult;
using winrt::com_ptr;

// From Windows 11 24H2, and so not in this SDK: read from Windows' own metadata.
struct __declspec(uuid("67c0ea62-1f85-5061-925a-239be0ac09cb")) __declspec(novtable) ICaptureSession5 : ::IInspectable {
  virtual HRESULT __stdcall get_MinUpdateInterval(INT64* value) = 0;
  virtual HRESULT __stdcall put_MinUpdateInterval(INT64 value) = 0;
};

/// Which pieces of the picture changed, so as to do nothing when they are elsewhere.
struct __declspec(uuid("ae99813c-c257-5759-8ed0-668c9b557ed4")) __declspec(novtable) ICaptureSession4 : ::IInspectable {
  virtual HRESULT __stdcall get_DirtyRegionMode(int* value) = 0;
  virtual HRESULT __stdcall put_DirtyRegionMode(int value) = 0;
};
struct __declspec(uuid("37869cfa-2b48-5ebf-9afb-dffd805defdb")) __declspec(novtable) ICaptureFrame2 : ::IInspectable {
  virtual HRESULT __stdcall get_DirtyRegions(void** value) = 0;
  virtual HRESULT __stdcall get_DirtyRegionMode(int* value) = 0;
};

inline FILE* logFile;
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

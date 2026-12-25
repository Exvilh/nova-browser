// The thread to NOVA's extension, which knows the tabs and is the one that opens pages.
// A WebSocket that only listens inside this computer, and only to that extension: browsers
// say where a connection comes from, and pages cannot change it.
#pragma once
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

class Bridge {
 public:
  static constexpr u_short kPort = 47830;
  static constexpr const char* kOrigin = "chrome-extension://pnblcekchopfdnjjogjfgfiobpifdjbb";

  /// `received` runs in another thread; an empty text means that the extension went away.
  bool start(std::function<void(std::string)> received) {
    WSADATA data;
    if (WSAStartup(MAKEWORD(2, 2), &data)) return false;
    listener_ = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    BOOL alone = TRUE;
    setsockopt(listener_, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<char*>(&alone), sizeof alone);
    sockaddr_in at{};
    at.sin_family = AF_INET, at.sin_port = htons(kPort), at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (bind(listener_, reinterpret_cast<sockaddr*>(&at), sizeof at) || listen(listener_, 4)) return false;
    std::thread([this, received] {
      for (;;) {
        SOCKET s = accept(listener_, nullptr, nullptr);
        if (s == INVALID_SOCKET) return;
        DWORD patience = 3000; // for the greeting; nobody may keep the door busy
        setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<char*>(&patience), sizeof patience);
        if (greet(s)) {
          patience = 60000; // the extension says something every 20 seconds
          setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<char*>(&patience), sizeof patience);
          client_ = s;
          std::string text;
          while (read(s, text)) if (!text.empty()) received(text);
          {
            std::scoped_lock l(lock_);
            client_ = INVALID_SOCKET;
          }
          received({});
        }
        closesocket(s);
      }
    }).detach();
    return true;
  }

  bool send(const std::string& text) {
    std::scoped_lock l(lock_);
    if (client_ == INVALID_SOCKET || text.size() > 0xffff) return false;
    std::string f = "\x81";
    if (text.size() < 126) f += char(text.size());
    else f += char(126), f += char(text.size() >> 8), f += char(text.size() & 255);
    f += text;
    return ::send(client_, f.data(), int(f.size()), 0) == int(f.size());
  }

 private:
  static bool all(SOCKET s, void* to, size_t n) {
    for (auto* p = static_cast<char*>(to); n;) {
      const int got = recv(s, p, int(n), 0);
      if (got <= 0) return false;
      p += got, n -= got;
    }
    return true;
  }

  static std::string header(const std::string& request, const std::string& name) {
    const auto at = request.find("\r\n" + name + ": ");
    if (at == std::string::npos) return {};
    const auto from = at + name.size() + 4;
    return request.substr(from, request.find("\r\n", from) - from);
  }

  static bool greet(SOCKET s) {
    std::string request;
    for (char c; request.size() < 8192 && !request.ends_with("\r\n\r\n") && all(s, &c, 1);) request += c;
    const std::string key = header(request, "Sec-WebSocket-Key");
    if (!request.starts_with("GET /nova ") || header(request, "Origin") != kOrigin || header(request, "Host") != "127.0.0.1:" + std::to_string(kPort) || key.size() != 24) {
      const char no[] = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
      ::send(s, no, sizeof no - 1, 0);
      return false;
    }
    std::string salted = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"; // the protocol's own
    BYTE hash[20];
    char text[64];
    DWORD size = sizeof text;
    if (BCryptHash(BCRYPT_SHA1_ALG_HANDLE, nullptr, 0, reinterpret_cast<PUCHAR>(salted.data()), ULONG(salted.size()), hash, sizeof hash)) return false;
    if (!CryptBinaryToStringA(hash, sizeof hash, CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, text, &size)) return false;
    const std::string yes = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + std::string(text) + "\r\n\r\n";
    return ::send(s, yes.data(), int(yes.size()), 0) == int(yes.size());
  }

  /// One whole message. Anything out of the ordinary ends the connection.
  static bool read(SOCKET s, std::string& text) {
    BYTE h[2], mask[4];
    if (!all(s, h, 2) || !(h[0] & 0x80) || !(h[1] & 0x80)) return false;
    const int kind = h[0] & 15;
    size_t n = h[1] & 127;
    if (n == 127) return false;
    if (n == 126) {
      BYTE l[2];
      if (!all(s, l, 2)) return false;
      n = l[0] << 8 | l[1];
    }
    if (!all(s, mask, 4)) return false;
    text.resize(n);
    if (n && !all(s, text.data(), n)) return false;
    for (size_t i = 0; i < n; i++) text[i] ^= mask[i & 3];
    if (kind != 1) text.clear();
    return kind == 1 || kind == 10; // text, or the answer to a ping
  }

  SOCKET listener_ = INVALID_SOCKET;
  std::atomic<SOCKET> client_ = INVALID_SOCKET;
  std::mutex lock_;
};

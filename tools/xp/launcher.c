/*
 * The Windows XP edition's launcher (ShareDoom / ShareQuake): the browser apps need Windows 10,
 * so on XP, Vista, 7 and 8 the game runs in Supermium (a Chromium fork that still supports them,
 * github.com/win32ss/supermium), which the player puts next to this program or installs. This
 * program serves the game's offline site (the "site" folder beside it) to that browser only, on
 * 127.0.0.1, and opens it in an app window with its own profile ("profile" beside it); when the
 * window closes, the server stops.
 *
 * Nothing here is newer than Windows XP: Winsock 2, CreateThread, CreateProcess. Built with
 * 32-bit MinGW against msvcrt (tools/xp/build.sh): APP_NAME and APP_TITLE name the game.
 *
 * The server answers GET and HEAD for files under site/ (no directory listings, nothing outside
 * it: ".." and absolute paths refused), from 127.0.0.1 only.
 */
#define _WIN32_WINNT 0x0501
#include <winsock2.h>
#include <windows.h>
#include <shellapi.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

#ifndef APP_NAME
#define APP_NAME "ShareDoom"
#endif
#ifndef APP_TITLE
#define APP_TITLE APP_NAME " for Windows XP"
#endif

static char root[MAX_PATH];        /* this program's folder */
static char site[MAX_PATH];        /* root\site */

static const struct { const char *ext, *type; } TYPES[] = {
    { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" },
    { ".mjs", "text/javascript; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
    { ".json", "application/json" }, { ".webmanifest", "application/manifest+json" },
    { ".wasm", "application/wasm" }, { ".png", "image/png" }, { ".jpg", "image/jpeg" },
    { ".svg", "image/svg+xml" }, { ".ico", "image/x-icon" }, { ".ogg", "audio/ogg" },
    { ".mp3", "audio/mpeg" }, { ".wav", "audio/wav" }, { ".txt", "text/plain; charset=utf-8" },
    { ".md", "text/plain; charset=utf-8" },
};

static const char *type_of(const char *path)
{
    const char *dot = strrchr(path, '.');
    size_t i;
    if (dot)
        for (i = 0; i < sizeof(TYPES) / sizeof(TYPES[0]); i++)
            if (!_stricmp(dot, TYPES[i].ext))
                return TYPES[i].type;
    return "application/octet-stream";
}

static void send_all(SOCKET s, const char *buf, int len)
{
    while (len > 0) {
        int n = send(s, buf, len, 0);
        if (n <= 0)
            return;
        buf += n;
        len -= n;
    }
}

static void reply(SOCKET s, const char *status, const char *body)
{
    char head[256];
    int n = _snprintf(head, sizeof(head), "HTTP/1.1 %s\r\nContent-Type: text/plain\r\nContent-Length: %d\r\nConnection: close\r\n\r\n",
                      status, (int) strlen(body));
    send_all(s, head, n);
    send_all(s, body, (int) strlen(body));
}

/* "/a/b%20c.js?x" -> "a\b c.js" under site, or 0 if it leaves the folder */
static int map_path(const char *url, char *out, size_t outlen)
{
    char rel[1024];
    size_t j = 0;
    const char *p = url;
    if (*p == '/')
        p++;
    while (*p && *p != '?' && *p != '#' && j < sizeof(rel) - 1) {
        if (*p == '%' && p[1] && p[2]) {
            char hex[3] = { p[1], p[2], 0 };
            rel[j++] = (char) strtol(hex, NULL, 16);
            p += 3;
        } else {
            rel[j++] = *p == '/' ? '\\' : *p;
            p++;
        }
    }
    rel[j] = 0;
    if (!rel[0])
        strcpy(rel, "index.html");
    if (strstr(rel, "..") || strchr(rel, ':') || rel[0] == '\\')
        return 0;
    if (_snprintf(out, outlen, "%s\\%s", site, rel) >= (int) outlen)
        return 0;
    out[outlen - 1] = 0;
    return 1;
}

static DWORD WINAPI serve_one(LPVOID arg)
{
    SOCKET s = (SOCKET) arg;
    char req[4096], method[8], url[1024], path[MAX_PATH * 2];
    int n = 0, r;
    HANDLE f;
    DWORD size, got;
    char head[512], *buf;

    while (n < (int) sizeof(req) - 1 && (r = recv(s, req + n, sizeof(req) - 1 - n, 0)) > 0) {
        n += r;
        req[n] = 0;
        if (strstr(req, "\r\n\r\n"))
            break;
    }
    req[n] = 0;
    if (sscanf(req, "%7s %1023s", method, url) != 2) {
        closesocket(s);
        return 0;
    }
    if (strcmp(method, "GET") && strcmp(method, "HEAD")) {
        reply(s, "405 Method Not Allowed", "GET and HEAD only");
    } else if (!map_path(url, path, sizeof(path))) {
        reply(s, "403 Forbidden", "outside the site");
    } else {
        f = CreateFileA(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
        if (f == INVALID_HANDLE_VALUE || (GetFileAttributesA(path) & FILE_ATTRIBUTE_DIRECTORY)) {
            if (f != INVALID_HANDLE_VALUE)
                CloseHandle(f);
            reply(s, "404 Not Found", "not found");
        } else {
            size = GetFileSize(f, NULL);
            n = _snprintf(head, sizeof(head),
                          "HTTP/1.1 200 OK\r\nContent-Type: %s\r\nContent-Length: %lu\r\nCache-Control: no-cache\r\n"
                          "Connection: close\r\n\r\n", type_of(path), (unsigned long) size);
            send_all(s, head, n);
            if (!strcmp(method, "GET")) {
                buf = (char *) malloc(65536);
                while (buf && ReadFile(f, buf, 65536, &got, NULL) && got)
                    send_all(s, buf, (int) got);
                free(buf);
            }
            CloseHandle(f);
        }
    }
    shutdown(s, SD_SEND);
    closesocket(s);
    return 0;
}

static DWORD WINAPI serve_all(LPVOID arg)
{
    SOCKET ls = (SOCKET) arg;
    for (;;) {
        struct sockaddr_in from;
        int fl = sizeof(from);
        SOCKET c = accept(ls, (struct sockaddr *) &from, &fl);
        HANDLE t;
        if (c == INVALID_SOCKET)
            return 0;
        if (from.sin_addr.s_addr != htonl(INADDR_LOOPBACK)) {      /* (never from another machine) */
            closesocket(c);
            continue;
        }
        t = CreateThread(NULL, 0, serve_one, (LPVOID) c, 0, NULL);
        if (t)
            CloseHandle(t);
        else
            closesocket(c);
    }
}

static int exists(const char *p)
{
    DWORD a = GetFileAttributesA(p);
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

/* Supermium's chrome.exe: beside this program (any folder named supermium*), or installed */
static int find_browser(char *out)
{
    WIN32_FIND_DATAA fd;
    HANDLE h;
    char pat[MAX_PATH], env[MAX_PATH];
    const char *vars[] = { "ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA", "APPDATA" };
    const char *subs[] = { "Supermium\\chrome.exe", "Supermium\\Application\\chrome.exe" };
    size_t i, k;

    _snprintf(pat, sizeof(pat), "%s\\supermium*", root);
    h = FindFirstFileA(pat, &fd);
    if (h != INVALID_HANDLE_VALUE) {
        do {
            if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
                /* (the zip unzipped here makes "Supermium"; into a folder of that name, one deeper) */
                _snprintf(out, MAX_PATH, "%s\\%s\\chrome.exe", root, fd.cFileName);
                if (exists(out)) { FindClose(h); return 1; }
                _snprintf(out, MAX_PATH, "%s\\%s\\Supermium\\chrome.exe", root, fd.cFileName);
                if (exists(out)) { FindClose(h); return 1; }
            }
        } while (FindNextFileA(h, &fd));
        FindClose(h);
    }
    for (i = 0; i < sizeof(vars) / sizeof(vars[0]); i++) {
        if (!GetEnvironmentVariableA(vars[i], env, sizeof(env)))
            continue;
        for (k = 0; k < sizeof(subs) / sizeof(subs[0]); k++) {
            _snprintf(out, MAX_PATH, "%s\\%s", env, subs[k]);
            if (exists(out))
                return 1;
        }
    }
    return 0;
}

int WINAPI WinMain(HINSTANCE inst, HINSTANCE prev, LPSTR cmdline, int show)
{
    WSADATA wsa;
    SOCKET ls;
    struct sockaddr_in a;
    int alen = sizeof(a);
    char browser[MAX_PATH], args[2048], *slash;
    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    (void) inst; (void) prev; (void) show;

    GetModuleFileNameA(NULL, root, sizeof(root));
    slash = strrchr(root, '\\');
    if (slash)
        *slash = 0;
    _snprintf(site, sizeof(site), "%s\\site", root);
    {
        char idx[MAX_PATH * 2];
        _snprintf(idx, sizeof(idx), "%s\\index.html", site);
        if (!exists(idx)) {
            MessageBoxA(NULL, "The game's files are missing: keep the \"site\" folder next to this program.", APP_TITLE, MB_ICONERROR);
            return 1;
        }
    }
    if ((!cmdline || strncmp(cmdline, "--serve-only ", 13)) && !find_browser(browser)) {
        MessageBoxA(NULL,
            APP_NAME " runs in Supermium on Windows XP, Vista, 7 and 8.\n\n"
            "Download Supermium's 32-bit \"nonsetup\" zip from github.com/win32ss/supermium/releases\n"
            "(on another computer if this one's browser cannot open the page), and unzip it here, next to\n"
            "this program: it makes a \"Supermium\" folder. An installed Supermium works too.\n\n"
            "Then start this program again.", APP_TITLE, MB_ICONINFORMATION);
        return 1;
    }
    if (WSAStartup(MAKEWORD(2, 2), &wsa)) {
        MessageBoxA(NULL, "Windows networking is not available.", APP_TITLE, MB_ICONERROR);
        return 1;
    }
    ls = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    memset(&a, 0, sizeof(a));
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    a.sin_port = 0;                                    /* (any free port) */
    if (ls == INVALID_SOCKET || bind(ls, (struct sockaddr *) &a, sizeof(a)) || listen(ls, 64)
        || getsockname(ls, (struct sockaddr *) &a, &alen)) {
        MessageBoxA(NULL, "Could not start the game's local server.", APP_TITLE, MB_ICONERROR);
        return 1;
    }
    CloseHandle(CreateThread(NULL, 0, serve_all, (LPVOID) ls, 0, NULL));

    /* tests (tools/xp/test.py): --serve-only FILE serves without a browser, the port in FILE */
    if (cmdline && !strncmp(cmdline, "--serve-only ", 13)) {
        FILE *pf = fopen(cmdline + 13, "w");
        if (pf) { fprintf(pf, "%d", ntohs(a.sin_port)); fclose(pf); }
        Sleep(INFINITE);
    }

    _snprintf(args, sizeof(args),
              "\"%s\" --app=http://127.0.0.1:%d/index.html --user-data-dir=\"%s\\profile\" --no-first-run "
              "--no-default-browser-check --autoplay-policy=no-user-gesture-required --disable-features=Translate "
              /* (no GPU, or none Chromium will use: WebGL from SwiftShader, which Supermium carries) */
              "--enable-unsafe-swiftshader",
              browser, ntohs(a.sin_port), root);
    memset(&si, 0, sizeof(si));
    si.cb = sizeof(si);
    if (!CreateProcessA(browser, args, NULL, NULL, FALSE, 0, NULL, root, &si, &pi)) {
        MessageBoxA(NULL, "Could not start Supermium.", APP_TITLE, MB_ICONERROR);
        return 1;
    }
    /* the game runs until its window closes (the browser's own process, its own profile) */
    WaitForSingleObject(pi.hProcess, INFINITE);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    closesocket(ls);
    WSACleanup();
    return 0;
}

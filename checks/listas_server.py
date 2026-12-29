"""Executa os handlers de listas com duas sessões simuladas e dados em memória."""
import os
import subprocess
import tempfile
from pathlib import Path

BASE = Path(__file__).resolve().parent / "build"
STUBS = r'''
#include <cassert>
#include <cstdlib>
#include <map>
#include <string>

struct String : std::string {
  using std::string::string;
  String() {}
  String(int n): std::string(std::to_string(n)) {}
  long toInt() const { return std::strtol(c_str(), nullptr, 10); }
};
struct Web {
  std::map<std::string, String> fields;
  String arg(const char *k) const {
    auto pos = fields.find(k);
    return pos == fields.end() ? String() : pos->second;
  }
  bool hasArg(const char *k) const { return fields.count(k); }
} gWebServer;
struct List { const char *url; bool enabled; int domainCount, lastUpdated; };
const char *a = "https://example.org/a";
const char *b = "https://example.org/b?x=1&d=a+b%20c";
const char *c = "https://example.org/c";
struct Config { int listCount; List lists[3]; };
Config gConfig;
int gListLastStatus[3], code, writes, syncs;
bool authorized;
bool requireAuth(bool write) { assert(write); if(!authorized) code = 401; return authorized; }
void sendJsonOk() { code = 200; }
void sendJsonErr(int status, const char *) { code = status; }
void saveConfig() { ++writes; }
struct Engine { void requestBackgroundSync(bool) { ++syncs; } } gHashEngine;
'''
TESTS = r'''
void init() {
  gConfig = {3, {{a,true,10,1}, {b,true,20,2}, {c,true,30,3}}};
  gListLastStatus[0] = 200; gListLastStatus[1] = 503; gListLastStatus[2] = 200;
  writes = syncs = code = 0;
  authorized = true;
}
void request(void (*action)(), const char *idx, const char *url) {
  code = 0;
  gWebServer.fields = {{"enabled","0"}};
  if(idx) gWebServer.fields["idx"] = idx;
  if(url) gWebServer.fields["expectedUrl"] = url;
  action();
}
int main() {
  for (auto action : {handleListDelete, handleListToggle}) {
    init();
    request(handleListDelete, "0", a);  // a outra aba removeu A
    assert(code == 200 && gConfig.listCount == 2);
    request(action, "1", b);             // a primeira ainda mostra B no índice 1
#ifdef ORIGINAL
    assert(code == 200 && writes == 2 && syncs == 2);
    assert(gConfig.listCount == 1 || !gConfig.lists[1].enabled);
#else
    assert(code == 409 && writes == 1 && syncs == 1 && gConfig.listCount == 2);
    assert(gConfig.lists[0].url == b && gConfig.lists[1].url == c);
    assert(gConfig.lists[1].enabled && gConfig.lists[1].domainCount == 30);
    assert(gListLastStatus[0] == 503 && gListLastStatus[1] == 200);
    request(action, "0", b);             // nova leitura e nova escolha explícita
    assert(code == 200 && writes == 2 && syncs == 2);
    if (action == handleListDelete) {
      assert(gConfig.listCount == 1 && gConfig.lists[0].url == c);
    } else {
      assert(!gConfig.lists[0].enabled && gConfig.lists[1].enabled);
      assert(gConfig.lists[0].domainCount == 0 && gListLastStatus[0] == 0);
    }
    init();
    const char *invalid[] = {nullptr, "", "-1", "3", "x", "0x", "1.2", " 0"};
    for (auto value : invalid) {
      request(action, value, nullptr);
      assert(code == 400 && !writes && !syncs && gConfig.listCount == 3);
    }
    for (auto value : {"", "https://example.org/A", "https://example.org/a?q=1"}) {
      request(action, "0", value);
      assert(code == 409 && !writes && !syncs && gConfig.listCount == 3);
    }
    authorized = false;
    request(action, "1", b);
    assert(code == 401 && !writes && !syncs);
    authorized = true;
    request(action, "1", nullptr);       // cliente legado
    assert(code == 200 && writes == 1 && syncs == 1);
#endif
  }
}
'''


def check(path, original):
    code = path.read_text()
    start = code.index("inline int requestedListIndex" if not original else "inline void handleListToggle")
    handlers = (code[start:code.index("inline void handleListAdd", start)] +
                code[code.index("inline void handleListDelete"):code.index("inline void handleListSchedule")])
    with tempfile.TemporaryDirectory() as tmp:
        cpp = Path(tmp) / "listas.cpp"
        cpp.write_text(STUBS + handlers + TESTS)
        for std in ("c++11", "c++17"):
            exe = Path(tmp) / "test"
            flags = ["-DORIGINAL"] if original else []
            subprocess.run([os.environ.get("CXX", "clang++"), "-std="+std, "-Wall", "-Wextra", "-Werror",
                            "-fsanitize=undefined", "-fno-sanitize-recover=all", *flags, str(cpp), "-o", str(exe)], check=True)
            subprocess.run([str(exe)], check=True)
            print(std, "base alterou C" if original else "alteração de C recusada sem gravação")


if __name__ == "__main__":
    check(Path(os.environ.get("BASE_LISTS", BASE / "web_server.h")), True)
    check(Path(os.environ.get("APP_LISTS", BASE / "listas_server.h")), False)

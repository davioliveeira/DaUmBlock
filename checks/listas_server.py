"""Executa os handlers de listas com duas sessões simuladas e dados em memória."""
import os
import subprocess
import tempfile
from pathlib import Path

BASE = Path(__file__).resolve().parent / "build"
STUBS = r'''
#include <cassert>
#include <cstdlib>
#include <cstdint>
#include <cstring>
#include <strings.h>
#include <map>
#include <string>

struct String : std::string {
  using std::string::string;
  String() {}
  String(int n): std::string(std::to_string(n)) {}
  String(unsigned n): std::string(std::to_string(n)) {}
  long toInt() const { return std::strtol(c_str(), nullptr, 10); }
  void trim() {} // fixtures have no surrounding whitespace
  bool equalsIgnoreCase(const char *s) const { return !strcasecmp(c_str(), s); }
};
struct Web {
  std::map<std::string, String> fields;
  String arg(const char *k) const {
    auto pos = fields.find(k);
    return pos == fields.end() ? String() : pos->second;
  }
  bool hasArg(const char *k) const { return fields.count(k); }
} gWebServer;
const char *a = "https://example.org/a";
const char *b = "https://example.org/b?x=1&d=a+b%20c";
const char *c = "https://example.org/c";
#define MAX_BLOCKLISTS 16
struct Config { int listCount; BlocklistSource lists[MAX_BLOCKLISTS]; };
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
  gConfig = {};
  gConfig.listCount = 3;
  const char *urls[] = {a, b, c};
  for (int i=0; i<3; ++i) {
    auto &item=gConfig.lists[i];
    safeStrCopy(item.url, urls[i], sizeof(item.url));
    item.enabled = true;
    item.domainCount = 10*(i+1);
    item.lastUpdated = i+1;
  }
  gListLastStatus[0] = 200; gListLastStatus[1] = 503; gListLastStatus[2] = 200;
  writes = syncs = code = 0;
  authorized = true;
}
void request(void (*action)(), const char *idx, const char *url, const char *revision=nullptr) {
  code = 0;
  gWebServer.fields = {{"enabled","0"}};
  if(idx) gWebServer.fields["idx"] = idx;
  if(url) gWebServer.fields["expectedUrl"] = url;
  if(revision) gWebServer.fields["revision"] = revision;
  action();
}
void add(const char *url) {
  gWebServer.fields = {{"name","Test"}, {"url",url}};
  handleListAdd();
}
int main() {
  init();
  gConfig.listCount=0;
  std::string prefix="https://example.org/";
  prefix.resize(191,'x');
  add((prefix+"1").c_str());
  add((prefix+"2").c_str());
#ifdef ORIGINAL
  assert(code==200 && gConfig.listCount==2 && !strcmp(gConfig.lists[0].url,gConfig.lists[1].url));
#else
  assert(code==400 && !gConfig.listCount && !writes && !syncs);
  add(prefix.c_str());
  assert(code==200 && gConfig.listCount==1 && writes==1 && syncs==1 && gListRevision==1);
  assert(gConfig.lists[0].url==prefix);
#endif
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
    assert(!strcmp(gConfig.lists[0].url,b) && !strcmp(gConfig.lists[1].url,c));
    assert(gConfig.lists[1].enabled && gConfig.lists[1].domainCount == 30);
    assert(gListLastStatus[0] == 503 && gListLastStatus[1] == 200);
    request(action, "0", b);             // nova leitura e nova escolha explícita
    assert(code == 200 && writes == 2 && syncs == 2);
    if (action == handleListDelete) {
      assert(gConfig.listCount == 1 && !strcmp(gConfig.lists[0].url,c));
    } else {
      assert(!gConfig.lists[0].enabled && gConfig.lists[1].enabled);
      assert(gConfig.lists[0].domainCount == 0 && gListLastStatus[0] == 0);
    }
    init();
    // Dados duplicados salvos por versões antigas. O número de fontes volta a ser três.
    safeStrCopy(gConfig.lists[2].url,b,sizeof(gConfig.lists[2].url));
    std::string old=std::to_string(gListRevision);
    request(handleListDelete,"0",a,old.c_str());
    assert(code==200 && writes==1);
    add(a);
    assert(code==200 && writes==2 && gConfig.listCount==3);
    request(action,"1",b,old.c_str());
    assert(code==409 && writes==2 && syncs==2 && gConfig.listCount==3);
    assert(gConfig.lists[1].enabled && gConfig.lists[1].domainCount==30);
    request(action,"1",b,std::to_string(gListRevision).c_str());
    assert(code==200 && writes==3 && syncs==3);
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
    config = (path.parent / "config.h").read_text()
    model = config[config.index("struct BlocklistSource"):config.index("struct AppConfig")]
    model += config[config.index("inline void safeStrCopy"):config.index("inline bool normalizeDomain")]
    prefix = "" if original else code[code.index("static uint32_t gListRevision"):code.index("inline void handleGetLists")]
    handlers = prefix + code[start:code.index("inline void handleListSchedule", start)]
    with tempfile.TemporaryDirectory() as tmp:
        cpp = Path(tmp) / "listas.cpp"
        cpp.write_text(STUBS.replace("#define MAX_BLOCKLISTS",model+"\n#define MAX_BLOCKLISTS") + handlers + TESTS)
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

"""Offline regression check for the network handlers. No ESP32, credentials or network needed."""
from __future__ import annotations

import hashlib
import ipaddress
import os
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE / "build"


def section(text, begin, end):
    start = text.index(begin)
    return text[start:text.index(end, start)]


def source(web):
    config = (BASE / "config.h").read_text()
    dns = (BASE / "local_dns.h").read_text()
    return "\n".join([
        PREAMBLE,
        section(config, "#define MAX_BLOCKLISTS", "// Legacy v3"),
        section(config, "inline void appendJsonEscaped", "// SSRF Protection"),
        section(dns, "inline bool parseIpv4Strict", "inline bool parseIpv6Strict"),
        section(dns, "inline void formatIpv4", "inline void formatIpv6"),
        STUBS,
        section(web, "inline void sendJsonOk", "inline String ipToStr"),
        section(web, "struct NetworkIpSettings" if "struct NetworkIpSettings" in web
                else "inline void handleSetupWifi", "inline void handleSetupFinish"),
        section(web, "inline void handleSaveNetworkSettings", "inline void handleSaveAccountSettings"),
        RUNNER,
    ])


PREAMBLE = r'''
#include <cassert>
#include <cctype>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <iostream>
#include <map>
#include <string>

struct String : std::string {
  using std::string::string;
  String() {}
  String(const std::string &s): std::string(s) {}
  void trim() {
    while (!empty() && isspace((unsigned char)front())) erase(begin());
    while (!empty() && isspace((unsigned char)back())) pop_back();
  }
};
'''

STUBS = r'''
struct IPAddress {
  uint8_t b[4] = {};
  IPAddress() {}
  IPAddress(uint8_t a, uint8_t c, uint8_t d, uint8_t e) : b{a,c,d,e} {}
  explicit IPAddress(const uint8_t *bytes) { memcpy(b,bytes,4); }
  // For the baseline only, accept well-formed IPv4 to isolate the missing subnet checks.
  bool fromString(const String &s){ return parseIpv4Strict(s.c_str(),b); }
  String toString() const { char text[16]; formatIpv4(b,text,sizeof(text)); return text; }
};
AppConfig gConfig;
bool gPendingReboot;
uint32_t gPendingRebootMs, nowMs;
int saves;
bool authorized;
bool requireAuth(bool csrf) { assert(csrf); return authorized; }
void addSecurityHeaders(){}
uint32_t millis(){ return nowMs; }
void delay(int v){ nowMs += v; }
void yield(){}
void saveConfig(){ ++saves; }
struct Stats {
  int writes = 0;
  void saveToFlash(){ ++writes; }
} gStats;
struct Web {
  std::map<String,String> args;
  int code = 0;
  String response;
  String arg(const char *name){ return args[name]; }
  void send(int status, const char *type, const String &text){
    assert(code == 0 && !strcmp(type, "application/json"));
    code = status;
    response = text;
  }
} gWebServer;
enum { WIFI_AP_STA=3, WL_CONNECTED=1, INADDR_NONE=0 };
struct Wifi {
  int mutations=0, begins=0;
  bool configOk=true, connectOk=true, dhcp=false;
  IPAddress ip, gateway, subnet;
  void mode(int){ ++mutations; }
  void setSleep(bool){ ++mutations; }
  void disconnect(bool){ ++mutations; }
  void setHostname(const char*){ ++mutations; }
  void begin(const char*, const char*){ ++mutations; ++begins; }
  bool config(int a, int b, int c){
    assert(a == INADDR_NONE && b == a && c == a);
    ++mutations; dhcp = true; ip=IPAddress(10,11,12,13); return true;
  }
  bool config(IPAddress i, IPAddress g, IPAddress s, IPAddress dns){
    assert(dns.toString()=="1.1.1.1");
    ++mutations; ip=i; gateway=g; subnet=s; return configOk;
  }
  IPAddress localIP(){ return ip; }
  int status(){ return connectOk ? WL_CONNECTED : 0; }
} WiFi;
'''

RUNNER = r'''
int main(){
  int route, ordinal, accepted=0, rejected=0, skipped=0;
  std::string expected, ip, gw, mask;
  while (std::cin >> ordinal >> route >> expected >> ip >> gw >> mask) {
    gWebServer = Web();
    WiFi = Wifi();
    gStats = Stats();
    saves = nowMs = gPendingRebootMs = 0;
    gPendingReboot = false;
    authorized = expected!="denied";
    memset(&gConfig,0,sizeof(gConfig));
    gConfig.useStaticIp = true;
    strcpy(gConfig.wifiSsid, "old");
    strcpy(gConfig.wifiPass, "dummy");
    strcpy(gConfig.hostname, "esp");
    strcpy(gConfig.staticIp, "10.1.2.3");
    strcpy(gConfig.gateway, "10.1.2.1");
    strcpy(gConfig.subnet, "255.255.255.0");
    AppConfig before;
    memcpy(&before,&gConfig,sizeof(before));
    auto &args=gWebServer.args;
    args["ssid"]="new"; args["pass"]="example"; args["host"]="valid-host";
    if (expected!="auto") args["useStatic"]=(expected=="dhcp"?"0":"1");
    args["ip"]=ip=="-"?"":ip; args["gw"]=gw=="-"?"":gw; args["sn"]=mask=="-"?"":mask;
    if (expected=="trim"){ args["ip"]="\t "+ip+" "; args["gw"]=gw+"\r\n"; args["sn"]=" "+mask; }
    if (expected=="null") args["ip"]=ip+std::string("\0x",2);
    if (expected=="host") args["host"]="bad.host";
    if (expected=="ssid") args["ssid"]="   ";
    WiFi.configOk=expected!="driver";
    WiFi.connectOk=expected!="timeout";
    if (route==0) handleSetupWifi(); else handleSaveNetworkSettings();
    auto check = [&](bool ok, const char *label){
      if (!ok) {
        std::cerr << "Case " << ordinal << " " << route << " " << expected << " " << ip << " " << gw
                  << " " << mask << " failed " << label << " response " << gWebServer.response << "\n";
        exit(1);
      }
    };
    if (expected=="valid" || expected=="trim" || expected=="dhcp" || expected=="auto" || expected=="legacy") {
      bool fixed=expected!="dhcp" && expected!="auto";
      check(gWebServer.code==200 && gWebServer.response.find("\"ok\":true")!=String::npos,"success");
      check(saves==1 && gConfig.wifiConfigured && gConfig.useStaticIp==fixed,"save once");
      check(gPendingReboot==bool(route) && (gPendingRebootMs>0)==bool(route) && gStats.writes==route,"reboot");
      check(String(gConfig.wifiSsid)=="new" && String(gConfig.wifiPass)=="example","credentials");
      check(String(gConfig.staticIp)==(fixed?ip:before.staticIp) &&
            String(gConfig.gateway)==(fixed?gw:before.gateway) &&
            String(gConfig.subnet)==(fixed?mask:before.subnet),"stored IP");
      if (!route){
        check(WiFi.begins==1 && WiFi.dhcp==!fixed,"driver mode");
        if (fixed) check(WiFi.ip.toString()==ip && WiFi.gateway.toString()==gw &&
                         WiFi.subnet.toString()==mask,"applied bytes");
      } else check(WiFi.mutations==0,"settings deferred");
      ++accepted;
    } else {
      check(!saves && !gStats.writes && !gPendingReboot && !gPendingRebootMs,"no persistence or reboot");
      check(memcmp(&before,&gConfig,sizeof(before))==0,"configuration identical");
      if(expected=="denied") check(!gWebServer.code && !WiFi.mutations, "auth exits first");
      else {
        int code=expected=="driver"?500:expected=="timeout"?200:400;
        check(gWebServer.code==code && gWebServer.response.find("\"ok\":false,\"error\":\"")!=String::npos,"status and JSON");
        if (expected=="old-format" || expected=="driver") check(WiFi.mutations>0 && !WiFi.begins,"after disconnect");
        else if (expected=="timeout") check(WiFi.begins==1 && nowMs>=14000,"connection timeout");
        else check(!WiFi.mutations && !nowMs,"no Wi-Fi change");
      }
      if(expected=="denied") ++skipped; else ++rejected;
    }
  }
  std::cout << accepted << " accepted, " << rejected << " rejected, " << skipped << " unauthorized\n";
}
'''


def cases(baseline):
    mask = "255.255.255.0"
    ip, gw = "10.42.0.53", "10.42.0.1"
    for route in range(2):
        for testip, testgw, testmask in [
            ("10.42.1.53", gw, mask), (ip, ip, mask),
            ("10.42.0.0", gw, mask), ("10.42.0.255", gw, mask),
            (ip, "10.42.0.0", mask), (ip, "10.42.0.255", mask),
            (ip, gw, "255.0.255.0"), (ip, gw, "0.0.0.0"), (ip, gw, "255.255.255.255"),
            ("10.0.0.2", "10.0.0.3", "255.255.255.254"),
            ("10.42.1.255", gw, "255.255.254.0"), ("10.42.2.1", gw, "255.255.254.0"),
            ("172.16.1.63", "172.16.1.62", "255.255.255.192"),
            ("172.16.1.64", "172.16.1.65", "255.255.255.192"),
            ("0.2.3.4", "0.2.3.5", mask), ("127.0.0.1", "127.0.0.2", mask),
            ("224.0.0.1", "224.0.0.2", mask), ("240.0.0.1", "240.0.0.2", mask),
            ("10.1.2.3", "127.0.0.1", "128.0.0.0"),
        ]:
            yield route, "legacy" if baseline else "invalid", testip, testgw, testmask
        yield route, "old-format" if baseline and not route else "invalid", "bad", gw, mask
        yield route, "valid", "10.42.1.0", "10.42.0.255", "255.255.254.0"
        yield route, "valid", "10.42.0.255", "10.42.1.1", "255.255.254.0"
        yield route, "valid", "10.42.1.53", "10.42.1.1", mask
        yield route, "valid", "10.0.0.1", "10.0.0.2", "255.255.255.252"
        yield route, "auto", "-", "-", "-"
        yield route, "dhcp", "bad", "bad", "bad"
        yield route, "denied", ip, gw, mask
        yield route, "host" if route else "ssid", ip, gw, mask
        if not route:
            yield route, "timeout", ip, gw, mask
        if baseline:
            continue
        if not route:
            yield route, "driver", ip, gw, mask
        yield route, "trim", ip, gw, mask
        yield route, "null", ip, gw, mask
        for bad in ["-", "1", "1.2.3", "1..2.3", "10.42.0.256", "1.2.3.4.5",
                    "10.42.0.01", "10.42.0.-1", "::1", "::ffff:10.42.0.1", "10.42.0.53x"]:
            yield route, "invalid", bad, gw, mask
            yield route, "invalid", ip, bad, mask
            yield route, "invalid", ip, gw, bad
        for prefix in range(1,31):
            network = ipaddress.IPv4Network(f"10.1.2.3/{prefix}", strict=False)
            yield route, "valid", "10.1.2.1", "10.1.2.2", network.netmask
            yield route, "invalid", network.network_address, "10.1.2.2", network.netmask
            yield route, "invalid", network.broadcast_address, "10.1.2.2", network.netmask
            yield route, "invalid", "10.1.2.1", network.network_address, network.netmask
            yield route, "invalid", "10.1.2.1", network.broadcast_address, network.netmask
        for gap in range(1,32):
            for bit in range(gap):
                # A non-contiguous mask with at least one isolated set bit after a gap.
                bits = (0xffffffff ^ ((1 << (gap+1))-1)) | (1 << bit)
                yield route, "invalid", "10.0.0.1", "10.0.0.2", ipaddress.IPv4Address(bits)


for baseline in [True,False]:
    filename = BASE / ("web_server.h" if baseline else "ip.h")
    rows = list(cases(baseline))
    raw = "".join(f"{index} " + " ".join(map(str,row)) + "\n" for index,row in enumerate(rows))
    label = "upstream" if baseline else "candidate"
    print(label, hashlib.sha256(filename.read_bytes()).hexdigest(), flush=True)
    print("Requests",len(rows),"including",sum(row[1]=="legacy" for row in rows),"legacy invalid saves",flush=True)
    with tempfile.TemporaryDirectory(dir=BASE) as directory:
        env = dict(os.environ, TMPDIR=directory, CLANG_MODULE_CACHE_PATH=directory)
        for standard in ["c++11","c++17"]:
            executable = Path(directory)/"test"
            print(standard, end=" ", flush=True)
            subprocess.run(["clang++","-std="+standard,"-O1","-Wall","-Wextra","-Werror","-fsanitize=undefined",
                            "-fno-sanitize-recover=all","-x","c++","-o",str(executable),"-"],
                           env=env, input=source(filename.read_text()), text=True, check=True)
            subprocess.run([str(executable)], env=env, input=raw, text=True, check=True)

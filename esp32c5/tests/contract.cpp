#include <initializer_list>
#include "../MangoGuard/guard.h"
#include <assert.h>

int main() {
  using namespace guard;
  assert(validID("guard-1_A") && !validID("g\"") && !validID("") && !validID("1234567890123456789012345"));
  for (auto address: {"10.0.0.1", "172.16.0.1", "172.31.1.2", "192.168.1.1"})
    assert(lanAddress(address));
  for (auto address: {"1.1.1.1", "127.0.0.1", "172.15.1.1", "172.32.2.1", "10.01.1.1",
                      "192.168.1.300", "10.1.1.1:80", "10.1.1.1/a", "10.1.1", "a.b.c.d"})
    assert(!lanAddress(address));
  Config c{"local", "12345678", "10.0.0.1", "guard1", {}};
  assert(valid(c));
  assert(!decodeKey("abcd", c.key));
  assert(!decodeKey("G00102030405060708090A0B0C0D0E0F101112131415161718191a1b1c1d1e1f", c.key));
  assert(decodeKey("000102030405060708090A0B0C0D0E0F101112131415161718191a1b1c1d1e1f", c.key));
  for (unsigned i=0; i < 32; ++i) assert(c.key[i] == i);
  char body[513], sig[65];
  const char *boot = "a0b1234567891234";
  Sample s{90, 1, -53, 36};
  assert(encode(body, c.id, 1799000000, boot, 1, s));
  assert(!strcmp(body, R"({"v":1,"id":"guard1","ts":1799000000,"boot":"a0b1234567891234","seq":1,"rssi":-53,"ch":36,"drops":1,"uptime":90})"));
  assert(sign(c.key, body, sig));
  assert(!strcmp(sig,"a7ce6812df4d52c5dfa82ce41fd5f18bd3c866e93be344bcc7d35145da8defd4"));
  const char *ack="69cd72b80325d58f816843f7998b60d2965fb20037bef31a7717f0d079ecbd83";
  assert(checkReply(c.key,sig,ack,64));
  assert(!checkReply(c.key,sig,ack,63));
  assert(!checkReply(c.key,sig,ack,65));
  sig[0]='f';
  assert(!checkReply(c.key,sig,ack,64));
  assert(!encode(body,c.id,1799000000,boot,0,s));
  assert(!encode(body,c.id,0,boot,1,s));
  assert(!encode(body,c.id,1799000000,"invalid",1,s));
  assert(encode(body,c.id,1799000000,boot,UINT32_MAX,{UINT32_MAX,UINT32_MAX,-127,1}));
  assert(encode(body,c.id,1799000000,boot,2,{90,1,0,196}));
  for (auto bad: {Sample{0,0,-128,1},Sample{0,0,-10,0},Sample{0,0,1,36},Sample{0,0,-55,197}})
    assert(!encode(body,c.id,1799000000,boot,2,bad));
  Journal j;
  for (unsigned i=0; i<17; ++i) j.push({30*i, i, -75, 1},State::NoReceipt);
  j.push({510, 17, -74, 6},State::Confirmed);
  j.push({540, 18, 0, 0},State::Offline);
  assert(j.size==12 && j.at(0).sample.uptime==210 && j.at(11).sample.uptime==540);
  assert(j.weakCount==17 && j.missingReceipts==17 && j.confirmed==1);
  puts("C5 contract, signatures, range validation and history passed");
}

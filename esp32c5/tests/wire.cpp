// Host adapter for beam/wire_linux_test.go. No network or board access.
#include "../MangoGuard/guard.h"
#include <ctime>

int main(int argc, char **argv) {
  uint8_t key[32];
  for (unsigned i = 0; i < sizeof key; ++i) key[i] = i;  // synthetic fixture
  char signature[65]{};
  if (argc == 2 && !strcmp(argv[1], "--verify")) {
    char reply[64];
    if (fread(signature, 1, 64, stdin) != 64 ||
        fread(reply, 1, sizeof reply, stdin) != sizeof reply || getchar() != EOF)
      return 2;
    return guard::checkReply(key, signature, reply, sizeof reply) ? 0 : 3;
  }
  char body[513];
  if (argc != 1 ||
      !guard::encode(body, "guard1", std::time(nullptr), "cd0e998377aa6234", 1, {80, 2, -79, 40}) ||
      !guard::sign(key, body, signature))
    return 1;
  return printf("%s\n%s\n", body, signature) < 0 ? 1 : 0;
}

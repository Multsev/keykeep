#include <stdbool.h>
#include <stdint.h>
void *kk_new_at(const char *path, const char *state);
void *kk_new(const char *path);
char *kk_call(void *session, const char *request);
void kk_free_text(char *response);
void kk_close(void *session);
char *kk_authenticated_pin(void *session);
bool kk_finish_erasure(void *session, const uint8_t *new_key);
bool kk_erasing(void *session);
bool kk_initialize_device(void *session, const uint8_t *key);
char *kk_shared_oauth(const char *request);
void *kk_mcp_signal(void *session);
void kk_wait_signal(void *signal);

void kk_relocate(void *session, const char *path);

#ifdef __APPLE__
int kk_remote_start(const char *host,const char *port,const char *user,int files,int *master,int *channel);
void kk_remote_resize(int fd,int rows,int cols);
#endif

uint64_t kk_index_version(void *session);
void *kk_disk_signal(void *session);
void kk_wait_disk(void *signal);

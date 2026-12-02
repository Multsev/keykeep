#include <stdio.h>
#include <util.h>
#include <unistd.h>
#include <stdlib.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/ioctl.h>
#include <errno.h>

int kk_remote_start(const char *host, const char *port, const char *user,
                    int files, int *master, int *channel) {
    const char *program = "/usr/bin/ssh";
    char login[300];
    if (snprintf(login, sizeof(login), "User=%s", user) >= sizeof(login)) return -1;
    const char *args[24] = {program, "-F", "/dev/null", "-o", "ForwardAgent=no",
        "-o", "ClearAllForwardings=yes", "-o", "PermitLocalCommand=no",
        "-o", "EscapeChar=none", "-p", port};
    int i = 13;
    if (*user) { args[i++] = "-o"; args[i++] = login; }
    args[i++] = files ? "-s" : "-tt";
    args[i++] = "--"; args[i++] = host;
    if (files) args[i++] = "sftp";
    args[i] = NULL;
    struct winsize size = {.ws_row=24,.ws_col=80};
    // Set TERM before fork. The child performs only async-signal-safe operations.
    setenv("TERM", "xterm-256color", 1);
    int pair[2] = {-1,-1};
    *channel = -1;
    if (files && socketpair(AF_UNIX, SOCK_STREAM, 0, pair) < 0) return -1;
    pid_t pid = forkpty(master, NULL, NULL, &size);
    if (pid == 0) {
        if (files) {
            close(pair[0]); dup2(pair[1], STDIN_FILENO); dup2(pair[1], STDOUT_FILENO); close(pair[1]);
        }
        execv(program, (char *const *)args); _exit(127);
    }
    if (files) {
        close(pair[1]);
        if (pid < 0) close(pair[0]);
        else { int yes=1; setsockopt(pair[0], SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes)); *channel=pair[0]; }
    }
    return pid;
}
void kk_remote_resize(int fd, int rows, int cols) {
    struct winsize size = {.ws_row=rows,.ws_col=cols};
    ioctl(fd, TIOCSWINSZ, &size);
}

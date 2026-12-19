"""Unprivileged offline launcher for hosts without user namespaces."""
import ctypes as c
import errno
import os
import platform
import sys

libc = c.CDLL(None, use_errno=True)
sec = c.CDLL("libseccomp.so.2")
# Landlock UAPI, Linux 6.2+. TRUNCATE must be mediated as well as WRITE_FILE.
CREATE, ADD, RESTRICT = 444, 445, 446
READ = (1 << 2) | (1 << 3)
EXEC = 1
WRITE = (1 << 1) | (1 << 4) | (1 << 5) | (1 << 7) | (1 << 8) | (1 << 13) | (1 << 14)


class PathRule(c.Structure):
    _pack_ = 1
    _fields_ = [('access', c.c_uint64), ('parent', c.c_int32)]


def check(value):
    if value < 0:
        raise OSError(c.get_errno(), "isolation unavailable")
    return value


def restrict_files(root, writable, node):
    if platform.machine() not in ("aarch64", "x86_64") or libc.syscall(CREATE, 0, 0, 1) < 3:
        raise RuntimeError("Landlock ABI 3 required")
    check(libc.prctl(38, 1, 0, 0, 0))
    mask = c.c_uint64((1 << 15) - 1)
    rules = check(libc.syscall(CREATE, c.byref(mask), c.sizeof(mask), 0))

    def allow(path, access):
        with_fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
        try:
            rule = PathRule(access, with_fd)
            check(libc.syscall(ADD, rules, 1, c.byref(rule), 0))
        finally:
            os.close(with_fd)

    for path in ['/usr/bin', '/usr/lib', '/usr/lib64', '/lib', '/lib64', '/usr/share/nodejs']:
        if os.path.exists(path):
            allow(path, READ | EXEC)
    site = f'/etc/python{sys.version_info.major}.{sys.version_info.minor}/sitecustomize.py'
    if os.path.isfile(site):
        allow(site, 4)
    node_real = os.path.realpath(node)
    allow(node_real, 4 | EXEC)
    node_prefix = os.path.dirname(os.path.dirname(node_real))
    if node_prefix not in ('', '/', '/usr') and not node_prefix.startswith('/usr/') and os.path.isdir(node_prefix):
        # Node installed outside /usr (setup-node, native installers) needs its
        # sibling runtime libraries and directory traversal under Landlock.
        allow(node_prefix, READ | EXEC)
    for path in ['/etc/ld.so.cache', '/etc/localtime', '/dev/urandom']:
        if os.path.exists(path):
            try: allow(path, 4)
            except OSError: pass
    if os.path.exists('/proc/self'):
        try: allow('/proc/self', READ)
        except OSError: pass
    allow('/dev/null', 6)
    allow(root, READ | EXEC | (WRITE if writable else 0))
    check(libc.syscall(RESTRICT, rules, 0))
    os.close(rules)


def restrict_calls():
    # Only existing stdio sockets and local process/thread primitives. No socket creation, signal
    # to other processes, process group escape, tracing, link or namespace APIs.
    sec.seccomp_init.restype = c.c_void_p
    sec.seccomp_rule_add.argtypes = (c.c_void_p, c.c_uint32, c.c_int, c.c_uint)
    sec.seccomp_rule_add.restype = c.c_int
    sec.seccomp_rule_add_array.argtypes = (c.c_void_p, c.c_uint32, c.c_int, c.c_uint, c.c_void_p)
    sec.seccomp_rule_add_array.restype = c.c_int
    ctx = c.c_void_p(sec.seccomp_init(0x00050000 | errno.EPERM))
    if not ctx:
        raise RuntimeError("seccomp unavailable")
    calls = """
      read write close close_range lseek pread64 pwrite64 readv writev preadv pwritev preadv2 pwritev2
      fstat stat lstat statx newfstatat statfs fstatfs access faccessat faccessat2 getcwd
      open openat openat2 creat readlink readlinkat getdents getdents64 fcntl flock
      chdir fchdir mkdir mkdirat rmdir unlink unlinkat rename renameat renameat2
      ftruncate truncate fsync fdatasync sync_file_range fallocate fadvise64 sendfile copy_file_range
      getsockname getsockopt getpeername setsockopt sendmsg recvmsg sendto recvfrom
      pipe pipe2 dup dup2 dup3 poll ppoll select pselect6 epoll_create epoll_create1
      epoll_ctl epoll_wait epoll_pwait epoll_pwait2 eventfd eventfd2 timerfd_create timerfd_settime
      timerfd_gettime ioctl umask times clock_gettime clock_getres gettimeofday time nanosleep
      clock_nanosleep getrandom getpid gettid getppid getuid geteuid getgid getegid getgroups
      getpgrp getpgid getsid getcpu uname sysinfo getrlimit getrusage sched_getaffinity
      sched_yield sched_getscheduler sched_getparam getpriority getresuid getresgid
      brk mmap munmap mprotect mremap madvise mincore msync arch_prctl set_tid_address
      futex futex_waitv set_robust_list rseq membarrier sigaltstack rt_sigaction
      rt_sigprocmask rt_sigreturn rt_sigsuspend rt_sigpending rt_sigtimedwait
      restart_syscall alarm setitimer prctl execve fork vfork wait4 waitid exit exit_group
    """
    def rule(name, action=0x7fff0000, *compares):
        nr = sec.seccomp_syscall_resolve_name(name.encode())
        if nr < 0:
            return
        if not compares:
            check(sec.seccomp_rule_add(ctx, c.c_uint32(action), nr, 0))
            return
        array = (Compare * len(compares))(*compares)
        check(sec.seccomp_rule_add_array(ctx, c.c_uint32(action), nr, len(compares),
                                         c.cast(array, c.c_void_p)))

    class Compare(c.Structure):
        _fields_ = [('arg', c.c_uint), ('op', c.c_int), ('a', c.c_uint64), ('b', c.c_uint64)]

    for name in calls.split():
        rule(name)
    # libc retries clone() on ENOSYS. Reject new namespaces and CLONE_PARENT.
    rule('clone3', 0x00050000 | errno.ENOSYS)
    rule('clone', 0x7fff0000, Compare(0, 7, 0x7e008080, 0))
    rule('prlimit64', 0x7fff0000, Compare(0, 4, 0, 0))
    check(sec.seccomp_load(ctx))


root, mode, node, command = sys.argv[1:]
restrict_files(root, mode == 'write', node)
restrict_calls()
os.execv('/bin/sh', ['sh', '-c', command])

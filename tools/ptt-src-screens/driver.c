// 用 upstream pttbbs 原始碼產生畫面位元組（不架站、不登入）：連結 mbbsd 的物件檔
// （main 改名成 ptt_main），自己假造 SHM／使用者狀態，從指定入口直接呼叫 upstream 的
// 畫面函式，畫面由 upstream 自己的 readdoent／psb／pfterm 畫出來，寫到 stdout。
// 按鍵從 stdin 進來（capture.mjs 等到 WAIT_MARK 才送下一個鍵）。
//
// 用法：driver <bbshome 絕對路徑> <seed 檔絕對路徑> <入口> [列數]
// 入口：
//   read:<板名>  enter_board＋Read()（文章列表；看板有進板畫面就先畫進板畫面）
//   fav          我的最愛（Favorite()，內容＝seed 的 F 列）
//   menu         主功能表（main_menu()）
//   menu:newmail 同上，但有新信（ALERT_NEW_MAIL）
//   mail         the mailbox (m_read()): seed M rows are mails in tester's mailbox, U rows
//                other existing users; Ctrl-P and y run upstream's m_send / mailbox_reply
//   wmsg:<模式>  先收下 seed 的 W 列水球（chat_on_msg_deliver），再進主功能表；之後送 ^R 就是
//                upstream 的回水球畫面（chat.c#chat_ui_write）。模式 default＝一般水球、ofo＝
//                一對一（UF_CHAT_OFO；d5d1a743 移除、6116f8a2 加回，
//                舊版沒有這個旗標時兩個模式畫面相同）。
// seed 檔（Big5，tab 分隔）：
//   B <brdname> <class> <desc> <板主 ID，多位用 />[ <flags>] 開一個看板（之後的 A／N 屬於它）；
//                                                          flags: r=BRD_NOREPLY (replies closed)
//   A <owner> <date> <score>     <flags> <title>          一篇文章；flags: m=marked b=置底
//   G <count> <owner> <title>                             批次 count 篇「<title> <i>」（無內文）
//   N <text>                                              一列進板畫面（notes）
//   F <brdname>                                           加進我的最愛
//   W <userid> <text>                                     一顆水球（依序收，只有 wmsg 入口用）
//   U <userid>                                            an existing user (can receive mail; the mail entry, or a
//                                                         read: entry whose scene seeds U rows)
//   M <from> <date> <flags> <title>                       a mail in tester's mailbox (body from L rows; flags: r=read m=marked)
#include "bbs.h"
#include <poll.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>

int ptt_main(int argc, char *argv[], char *envp[]);

static void die(const char *m) { fprintf(stderr, "driver: %s\n", m); exit(2); }

// 幀尾：upstream 要阻塞等 stdin（＝這一幀畫完、pfterm 已 flush）時，在 stdout 寫 WAIT_MARK，
// capture.mjs 收到它才切幀、送下一個鍵；沒等到它就結束＝失敗。以前靠「多久沒輸出」猜，機器忙時
// 會切出半幀、或把還沒死透的 die() 當成功。APC 字串 pfterm 不會吐；capture.mjs 的 WAIT_MARK 要同一串。
// generate.sh 以 -Wl,--wrap=read,--wrap=select,--wrap=poll 連結：igetch.c 直接 read(0)，
// 有 attached_fd 時先 select(NULL)，nios.c 則 poll(INFTIM)；三條都經過這裡。
// 只在「真的會阻塞」時寫：stdin 已有資料（typeahead／prefetch）或有逾時的等待都不是幀尾。
#define WAIT_MARK "\x1b_ptt-src-screens:wait\x1b\\"
int __real_poll(struct pollfd *fds, nfds_t n, int timeout);
ssize_t __real_read(int fd, void *buf, size_t n);
int __real_select(int n, fd_set *r, fd_set *w, fd_set *e, struct timeval *tv);

static void mark_wait(void)
{
    struct pollfd p = { .fd = 0, .events = POLLIN };
    if (__real_poll(&p, 1, 0) > 0)
        return;
    if (write(1, WAIT_MARK, sizeof(WAIT_MARK) - 1) < 0)
        die("write wait mark");
}

ssize_t __wrap_read(int fd, void *buf, size_t n)
{
    if (fd == 0)
        mark_wait();
    return __real_read(fd, buf, n);
}

int __wrap_select(int n, fd_set *r, fd_set *w, fd_set *e, struct timeval *tv)
{
    if (!tv && r && n > 0 && FD_ISSET(0, r))
        mark_wait();
    return __real_select(n, r, w, e, tv);
}

int __wrap_poll(struct pollfd *fds, nfds_t n, int timeout)
{
    if (timeout < 0)
        for (nfds_t i = 0; i < n; i++)
            if (fds[i].fd == 0 && (fds[i].events & POLLIN)) {
                mark_wait();
                break;
            }
    return __real_poll(fds, n, timeout);
}

// PTT runs the ipc.svc daemon, so its waterball reply opens the reply panel.
// The driver has no daemon, and upstream no longer falls back to local signals
// when it is missing (ptt/pttbbs 9df8fe74): ^R would show the IPC error instead.
// generate.sh links with --wrap=ipc_check_reconnect, so the reply's connection
// check sees a live service. Callers inside ipc.o are not wrapped; the screens
// never send, so no packet needs a real socket.
int __wrap_ipc_check_reconnect(void)
{
    return 0;
}

// A waterball written in the chat window goes to ipc.svc
// (common/bbs/message.c#write_message_full → ipc_chatmsg_send). generate.sh links
// with --wrap=ipc_chatmsg_send and the driver answers as a service that delivered
// it, so the window records the line and moves its sender's tab first, as on PTT.
int __wrap_ipc_chatmsg_send(const char *to_userid, pid_t to_pid, uint32_t to_person,
                         uint32_t flags, const char *from_userid, pid_t from_pid,
                         int from_uslot, int msgmode, const char *text)
{
    (void)to_userid; (void)to_pid; (void)to_person; (void)flags;
    (void)from_userid; (void)from_pid; (void)from_uslot; (void)msgmode; (void)text;
    return 0;
}

// PTT keeps read marks in readmark.svc, which mbbsd requires since ptt/pttbbs
// e0f8b7c8 (no more .brc3 files in home). Unreachable, the list shows a pause
// ("文章已讀資料服務無法連線…") and then counts every post as read. generate.sh links
// with --wrap=svc_connect: a connection to readmark.svc gets the answer of a
// service that keeps no marks for tester ("OK 0", nothing read), so every post
// shows unread until opened, as with an empty .brc3 before. Other services
// connect as before (and fail: there are none).
int __real_svc_connect(const char *sock_path);

int __wrap_svc_connect(const char *sock_path)
{
    static int peer = -1;
    static const char ok[] = "OK 0\n";
    int sv[2];

    if (!sock_path || !strstr(sock_path, "/readmark.svc.sock"))
        return __real_svc_connect(sock_path);
    // The previous request's other end: its caller has read the answer and closed.
    if (peer >= 0)
        close(peer);
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) < 0)
        die("socketpair");
    // The request stays unread in the socket buffer; the answer ends at EOF.
    if (write(sv[1], ok, sizeof(ok) - 1) < 0 || shutdown(sv[1], SHUT_WR) < 0)
        die("readmark answer");
    peer = sv[1];
    return sv[0];
}

// The account records live in person.svc (ptt/pttbbs a99d0180; before it, the
// .PASSWDS file at an absolute BBSHOME path the driver cannot write). The mail
// entry keeps the few records it needs in a table by person ID and answers
// passwd_query/passwd_load_user as person.svc would (generate.sh wraps both;
// passwd_load_user calls passwd_query inside passwd.o, which a wrap cannot reach,
// so it is wrapped too).
#ifndef PERM_ACCEPTED
#define PERM_ACCEPTED PERM_LOGINOK // renamed in ptt/pttbbs e3463855
#endif
#define OTHER_LEVEL (PERM_BASIC | PERM_CHAT | PERM_PAGE | PERM_POST | PERM_ACCEPTED | PERM_READMAIL)
#define MAX_PW 32 // accounts: moderators, tester and the U rows
static userec_t pw_table[MAX_PW]; // indexed by person ID - 1
static int pw_count = 0;      // highest person ID with a record

int __wrap_passwd_query(int num, userec_t *buf)
{
    if (num < 1 || num > pw_count)
        return -1;
    *buf = pw_table[num - 1];
    return 0;
}

int __wrap_passwd_load_user(const char *userid, userec_t *buf)
{
    int unum = searchuser(userid, NULL);
    if (unum < 1 || unum > pw_count)
        return -1;
    *buf = pw_table[unum - 1];
    return unum;
}

// 輸出要可重現（fixture 進 repo，有 diff＝upstream 改了畫面）：時間釘死。
// 執行檔自己定義的 time() 會蓋過 libc 的（動態連結的符號解析先找執行檔）。
#define FIXED_NOW 1790500000 /* 2026-09-27 (UTC) */
time_t time(time_t *t)
{
    if (t)
        *t = FIXED_NOW;
    return FIXED_NOW;
}

#define MAX_FAV 16
static char fav_names[MAX_FAV][IDLEN + 1];
static int fav_count = 0;

// 水球只在 wmsg 入口才送進來：其他場景的畫面不能被它改到（fixture 要逐位元組不變）。
// More than the chat window keeps (chat.c#CHAT_MAX_PEERS = 16), so a scene can
// push its oldest sender out.
#define MAX_WB 24
static char wb_from[MAX_WB][IDLEN + 1];
static char wb_text[MAX_WB][76];
static int wb_count = 0;

// 寄件人各佔一個 UTMP->uinfo（在線；ptt/pttbbs 78c16c9b 起不在 SHM）。PTT 的水球由 ipc.svc
// 送到收件人的連線，mbbsd 收到時呼叫 chat.c#chat_on_msg_deliver（ptt/pttbbs dc1e813e 起
// SHM 的 msgs[] 不再使用）；driver
// 沒有 ipc.svc，照 IPC 封包（ipc_chatmsg_t）的欄位直接交給它。
static void inject_waterballs(void)
{
    int users = 0;
    for (int i = 0; i < wb_count; i++) {
        int slot = 0;
        for (int u = 1; u <= users; u++)
            if (strcmp(UTMP->uinfo[u].userid, wb_from[i]) == 0)
                slot = u;
        if (!slot) {
            slot = ++users;
            userinfo_t *u = &UTMP->uinfo[slot];
            STRLCPY(u->userid, wb_from[i]);
            u->pid = 10000 + slot;
            u->chatmsg = CHATMSG_ON;
        }
        ipc_chatmsg_t w;
        memset(&w, 0, sizeof(w));
        STRLCPY(w.from_userid, wb_from[i]);
        STRLCPY(w.to_userid, currutmp->userid);
        w.from_pid = UTMP->uinfo[slot].pid;
        w.from_uslot = slot;
        w.msgmode = MSGMODE_WRITE;
        w.timestamp = FIXED_NOW;
        STRLCPY(w.text, wb_text[i]);
        w.to_pid = 0; // every session of tester: the driver is the only one
        if (!chat_on_msg_deliver(&w))
            die("deliver waterball");
    }
}

// Accounts live in person.svc since ptt/pttbbs a99d0180, and everyone finds
// them by userid or person ID in its read-only person SHM (person_shm.h;
// searchuser, getuserid and board moderators all go through it). The driver
// makes a person SHM of its own with upstream's writer (person_shm_make/put)
// under a name of this process, maps it as a reader, and unlinks the name at
// once: the mappings stay, and nothing is left behind however the driver ends
// (capture.mjs may SIGKILL it).
static uint32_t persons = 0; // the highest person ID given

static void make_person_shm(void)
{
    char name[64];
    snprintf(name, sizeof(name), "/ptt-src-screens.%d", (int)getpid());
    person_shm_set_name(name);
    if (person_shm_make(MAX_PW) < 0)
        die("person_shm_make");
    person_shm_set_ready(1);
    if (!person_shm_ready())
        die("person_shm map");
    bbs_shm_unlink(name);
}

// The person ID of userid, given the next one when it has no account yet.
static uint32_t person_of(const char *userid, unsigned int level)
{
    uint32_t id = person_find(userid, NULL);
    if (id)
        return id;
    if (persons >= MAX_PW)
        die("too many accounts");
    person_shm_entry_t e;
    memset(&e, 0, sizeof(e));
    e.person_id = ++persons;
    e.published = 1000000;
    e.bbs_userlevel = level;
    STRLCPY(e.userid, userid);
    if (person_shm_put(&e) < 0)
        die("person_shm_put");
    return e.person_id;
}

// 板主是 bh->moderators 裡的 user_t（PERSON_TAG | person ID，upstream 的 user_set_person），
// 顯示時照 common/bbs/cache.c#board_format_moderators 從 person SHM 查名字：
// 同一個 ID 只登記一次，種子的 "a/b" 依序成為第 1、2 位板主。
static void seed_moderators(boardheader_t *bh, const char *list)
{
    char buf[IDLEN * MAX_BMs + MAX_BMs];
    STRLCPY(buf, list);
    int m = 0;
    for (char *id = strtok(buf, "/"); id && m < MAX_BMs; id = strtok(NULL, "/"))
        user_set_person(&bh->moderators[m++], person_of(id, OTHER_LEVEL));
}

// Mail entry: accounts that exist (U rows) and the mails of tester's mailbox (M rows).
#define MAX_MAILUSERS 8
static char mail_users[MAX_MAILUSERS][IDLEN + 1];
static int mail_user_count = 0;
static int mail_serial = 0;

static void append_body(const char *fpath, const char *text)
{
    FILE *af = fopen(fpath, "a");
    if (!af) die("body open");
    fprintf(af, "%s\n", text);
    fclose(af);
}

static void seed(const char *path)
{
    FILE *fp = fopen(path, "r");
    if (!fp) die("seed open");
    char line[1024], dir[PATHLEN];
    int bid = 0;
    char bname[IDLEN + 1] = "";
    int serial = 0, bottoms = 0;
    // The last A article: its body is the L lines after it, or "body" when none follow.
    char art[PATHLEN] = "";
    int art_lines = 0;
    while (fgets(line, sizeof(line), fp)) {
        line[strcspn(line, "\n")] = 0;
        if (art[0] && line[0] != 'L') {
            if (!art_lines) append_body(art, "body");
            art[0] = 0;
        }
        char *f[8] = {0};
        int n = 0;
        for (char *p = line; n < 8; ) {
            f[n++] = p;
            char *t = strchr(p, '\t');
            if (!t) break;
            *t = 0;
            p = t + 1;
        }
        if (f[0][0] == 'B' && n >= 5) {
            boardheader_t *bh = &SHM->bcache[bid];
            memset(bh, 0, sizeof(*bh));
            STRLCPY(bh->brdname, f[1]);
            STRLCPY(bh->bclass, f[2]);
            STRLCPY(bh->desc, f[3]);
            seed_moderators(bh, f[4]);
            if (n >= 6 && strchr(f[5], 'r')) bh->brdattr |= BRD_NOREPLY;
            // Per-board runtime values live in SHM->brt (ptt/pttbbs 0805e2e7).
            getbrt(bid + 1)->nuser = 42;
            bid++;
            SHM->Bnumber = bid;
            bottoms = 0;
            STRLCPY(bname, f[1]);
            setbpath(dir, bname);
            char cmd[PATHLEN * 2];
            snprintf(cmd, sizeof(cmd), "mkdir -p %s", dir);
            if (system(cmd)) die("mkdir");
            // 沒有 .DIR 的看板 enter_board 會失敗：先建一個空的。
            setbdir(dir, bname);
            FILE *df = fopen(dir, "a");
            if (!df) die("touch .DIR");
            fclose(df);
        } else if (f[0][0] == 'G' && n >= 4) {
            // 批次產生 <count> 篇「<title> <i>」：填滿高終端的一頁用。
            if (!bid) die("G before B");
            int count = atoi(f[1]);
            for (int i = 1; i <= count; i++) {
                fileheader_t fh;
                memset(&fh, 0, sizeof(fh));
                snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X", 1790000000 + serial, serial);
                serial++;
                STRLCPY(fh.owner, f[2]);
                STRLCPY(fh.date, "10/01");
                snprintf(fh.title, sizeof(fh.title), "%s %d", f[3], i);
                setbdir(dir, bname);
                if (append_record(dir, &fh, sizeof(fh)) < 0) die("append_record");
            }
        } else if (f[0][0] == 'A' && n >= 6) {
            if (!bid) die("A before B");
            fileheader_t fh;
            memset(&fh, 0, sizeof(fh));
            snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X", 1790000000 + serial, serial);
            serial++;
            STRLCPY(fh.owner, f[1]);
            STRLCPY(fh.date, f[2]);
            // 推文數：upstream 拆成 upvote／downvote 兩格，列表顯示的是兩者的差
            // （FHDR_SCORE）。seed 只給淨值，正的放推、負的放噓。
            int score = atoi(f[3]);
            fh.upvote = score > 0 ? score : 0;
            fh.downvote = score < 0 ? -score : 0;
            if (strchr(f[4], 'm')) fh.filemode |= FILE_MARKED;
            STRLCPY(fh.title, f[5]);
            // 置底：upstream 的置底是 boardheader_t.bottom[] 裡的 AID 參照（指回 .DIR 裡
            // 掛 FILE_BOTTOM 的原文，common/bbs/cache.c#resolve_board_bottoms），列表尾端
            // 另外畫一列 ★。舊版另存 .DIR.bottom 副本的做法已移除。
            if (strchr(f[4], 'b')) {
                if (bottoms >= MAX_BOTTOM_POSTS) die("too many bottoms");
                fh.filemode |= FILE_BOTTOM;
                SHM->bcache[bid - 1].bottom[bottoms++] = fn2aidu(fh.filename);
            }
            char fpath[PATHLEN];
            setbfile(fpath, bname, fh.filename);
            FILE *af = fopen(fpath, "w");
            if (af) {
                // pmore 認的檔頭（作者／看板、標題、時間）＋本文。標題／時間是 Big5 跳脫
                // （本檔是 UTF-8；字串拆開寫，免得 \xc3 吃掉後面的 D）。
                fprintf(af, STR_AUTHOR1 " %s (%s) " STR_POST1 " %s\n", fh.owner, fh.owner, bname);
                fprintf(af, "\xbc\xd0\xc3" "D: %s\n", fh.title);
                fprintf(af, "\xae\xc9\xb6\xa1: Sun Sep 27 12:00:00 2026\n");
                fprintf(af, "\n");
                fclose(af);
            }
            STRLCPY(art, fpath);
            art_lines = 0;
            setbdir(dir, bname);
            if (append_record(dir, &fh, sizeof(fh)) < 0) die("append_record");
        } else if (f[0][0] == 'N' && n >= 2) {
            if (!bid) die("N before B");
            char fpath[PATHLEN];
            setbfile(fpath, bname, fn_notes);
            FILE *nf = fopen(fpath, "a");
            if (!nf) die("notes open");
            fprintf(nf, "%s\n", f[1]);
            fclose(nf);
            // Read() 只在 bnote 非 0 時畫進板畫面（bbs.c#Read 的 board_bnote；ptt/pttbbs
            // daaa9285 以前是 bupdate 的時間）。
            SHM->bcache[bid - 1].bnote = 1;
        } else if (f[0][0] == 'F' && n >= 2) {
            if (fav_count >= MAX_FAV) die("too many favs");
            STRLCPY(fav_names[fav_count], f[1]);
            fav_count++;
        } else if (f[0][0] == 'W' && n >= 3) {
            if (wb_count >= MAX_WB) die("too many waterballs");
            STRLCPY(wb_from[wb_count], f[1]);
            STRLCPY(wb_text[wb_count], f[2]);
            wb_count++;
        } else if (f[0][0] == 'U' && n >= 2) {
            if (mail_user_count >= MAX_MAILUSERS) die("too many users");
            STRLCPY(mail_users[mail_user_count++], f[1]);
        } else if (f[0][0] == 'M' && n >= 5) {
            // A mail in tester's mailbox. The file has the header pmore reads from a mail
            // (author, title, time; no board).
            fileheader_t fh;
            memset(&fh, 0, sizeof(fh));
            snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X", 1790100000 + mail_serial, mail_serial);
            mail_serial++;
            STRLCPY(fh.owner, f[1]);
            STRLCPY(fh.date, f[2]);
            if (strchr(f[3], 'r')) fh.filemode |= FILE_READ;
            if (strchr(f[3], 'm')) fh.filemode |= FILE_MARKED;
            STRLCPY(fh.title, f[4]);
            char fpath[PATHLEN];
            sethomefile(fpath, "tester", fh.filename);
            FILE *mf = fopen(fpath, "w");
            if (!mf) die("mail open");
            fprintf(mf, STR_AUTHOR1 " %s (%s)\n", fh.owner, fh.owner);
            fprintf(mf, "\xbc\xd0\xc3" "D: %s\n", fh.title);
            fprintf(mf, "\xae\xc9\xb6\xa1: Sun Sep 27 12:00:00 2026\n");
            fprintf(mf, "\n");
            fclose(mf);
            STRLCPY(art, fpath);
            art_lines = 0;
            char mdir[PATHLEN];
            sethomedir(mdir, "tester");
            if (append_record(mdir, &fh, sizeof(fh)) < 0) die("append_record mail");
        } else if (f[0][0] == 'L' && n >= 2) {
            // One body line of the last A article (a long quote, a line wider than the screen).
            if (!art[0]) die("L before A");
            append_body(art, f[1]);
            art_lines++;
        }
    }
    if (art[0] && !art_lines) append_body(art, "body");
    fclose(fp);
    // getbnum 對 bsorted 做二分搜尋：用 upstream 自己的排序（板名／分類兩份）。
    sort_bcache();
    for (int i = 1; i <= bid; i++)
        setbtotal(i);
}

// Registers the accounts of the mail entry (tester first, then the U rows) the way
// upstream finds them: an entry in the person SHM, and a record each.
static void register_mail_users(void)
{
    for (int i = -1; i < mail_user_count; i++) {
        const char *id = i < 0 ? "tester" : mail_users[i];
        unsigned int level = i < 0 ? pwcuser.userlevel : OTHER_LEVEL;
        uint32_t person = person_of(id, level);
        if (i < 0) {
            usernum = person;
            pwcuser.person_id = person;
        }
        userec_t *u = &pw_table[person - 1];
        if ((int)person > pw_count)
            pw_count = person;
        memset(u, 0, sizeof(*u));
        u->person_id = person;
        STRLCPY(u->userid, id);
        u->userlevel = level;
        u->firstlogin = 1000000;
        u->numlogindays = 1000;
        u->lastlogin = FIXED_NOW;
        char home[PATHLEN], cmd[PATHLEN * 2];
        sethomepath(home, id);
        snprintf(cmd, sizeof(cmd), "mkdir -p %s", home);
        if (system(cmd)) die("mkdir mail home");
    }
}

int main(int argc, char *argv[])
{
    if (argc < 4) die("usage: driver <bbshome> <seed> <entry> [rows]");
    int rows = argc >= 5 ? atoi(argv[4]) : 24;
    if (rows < 24) die("rows");
    if (chdir(argv[1])) die("chdir");

    SHM = calloc(1, sizeof(SHM_t));
    if (!SHM) die("calloc");
    SHM->version = SHM_VERSION;
    SHM->size = sizeof(SHM_t);
    SHM->loaded = 1;
    SHM->Ptouchtime = 1;
    bcache = SHM->bcache;
    // The sessions online have their own SHM since ptt/pttbbs 78c16c9b
    // (utmp_shm.h, made by utmp.svc); a calloc'd one stands in, as for SHM.
    UTMP = calloc(1, sizeof(utmp_shm_t));
    if (!UTMP) die("calloc utmp");
    UTMP->version = UTMP_SHM_VERSION;
    UTMP->size = sizeof(utmp_shm_t);
    UTMP->ready = 1;
    make_person_shm();

    currutmp = &UTMP->uinfo[0];
    STRLCPY(pwcuser.userid, "tester");
    STRLCPY(currutmp->userid, "tester");
    pwcuser.userlevel = PERM_BASIC | PERM_CHAT | PERM_PAGE | PERM_POST | PERM_ACCEPTED;
    currutmp->pid = getpid();
    now = FIXED_NOW;
    login_start_time = FIXED_NOW;

    char home[PATHLEN];
    sethomepath(home, "tester");
    char cmd[PATHLEN * 2];
    // tmp/: post_draft_path writes a new post there before bof names it.
    snprintf(cmd, sizeof(cmd), "mkdir -p %s tmp", home);
    if (system(cmd)) die("mkdir home");

    seed(argv[2]);

    // init_io 沒叫的話 pfterm 的輸出緩衝不存在，什麼都不會寫出來。
    init_io();
    term_init();
    term_set_size(80, rows);
    initscr();

    const char *entry = argv[3];
    if (strncmp(entry, "read:", 5) == 0) {
        // currboard 先清空：brc_initial_board 看到同名會走捷徑、不設 currbid。
        currboard = "";
        // A scene with U rows answers a board reply to the author's mailbox
        // (bbs.c#do_reply → mail.c#mail_reply finds the author's account).
        if (mail_user_count) {
            register_mail_users();
            currutmp->person_id = usernum;
        }
        if (enter_board(entry + 5) < 0) die("enter_board");
        Read();
    } else if (strcmp(entry, "fav") == 0) {
        fav_load();
        for (int i = 0; i < fav_count; i++) {
            int bid = getbnum(fav_names[i]);
            if (bid <= 0) die("fav board");
            fav_add_board(bid);
        }
        Favorite();
    } else if (strcmp(entry, "mail") == 0) {
        // m_read needs PERM_READMAIL; only this entry gets it, so no other screen changes.
        pwcuser.userlevel |= PERM_READMAIL;
        register_mail_users();
        currutmp->person_id = usernum;
        // Upstream keeps the new-mail alert per session (mail.c#alerts_get) and
        // derives it from unread mail in the mailbox on first use; the seeded
        // mails must not turn the title bar into 「你有新信件」 (only menu:newmail does).
        alerts_clear(ALERT_NEW_MAIL);
        m_read();
    } else if (strcmp(entry, "menu") == 0) {
        main_menu();
    } else if (strcmp(entry, "menu:newmail") == 0) {
        // 有新信：menu.c#redraw_title 看 ISNEWMAIL 把標題列中段換成「你有新信件」。
        alerts_add(ALERT_NEW_MAIL);
        main_menu();
    } else if (strncmp(entry, "wmsg:", 5) == 0) {
        if (strcmp(entry + 5, "ofo") == 0) {
#ifdef UF_CHAT_OFO
            pwcuser.uflag |= UF_CHAT_OFO;
#endif
        } else if (strcmp(entry + 5, "default") != 0)
            die("wmsg mode");
        currutmp->chatmsg = CHATMSG_ON;
        // chat.c's ^R key hook opens the reply window only once login is done.
        is_login_ready = 1;
        inject_waterballs();
        main_menu();
    } else {
        die("entry");
    }
    oflush();
    return 0;
}

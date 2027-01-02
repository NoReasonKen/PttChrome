// PTT's services, for the driver. mbbsd keeps less and less itself: it asks a
// daemon over a UNIX socket (bof/include/svcmsg.h: "<head> <size>\n", then
// "<key> <length>\n<value>\n" for each field; one request a connection) and the
// answer decides what a screen shows. The driver runs no daemon, so a connection
// to one of the services below is answered here, over the same wire, as PTT's
// service answers for tester. Nothing that draws is replaced.
//
// driver.mk links with --wrap=toconnect3, the one place upstream connects. A
// service not listed here is not there: the connection fails as it does without
// the daemon. A command that a listed service does not know here ends the driver
// (exit 2, with its name) instead of giving a screen of an error PTT never shows.
#include "bbs.h"
#include "bof.h"
#include "bof_charset.h"
#include "mailbox_svc.h"
#include "person_shm.h"
#include "site_convert.h"
#include "site_policy.h"
#include "svcmsg.h"
#include <pthread.h>
#include <stdarg.h>
#include <sys/socket.h>

ssize_t __real_read(int fd, void *buf, size_t n);

// Runs in the thread of a connection: _exit, so that nothing is flushed twice.
static void svc_die(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    fprintf(stderr, "driver: ");
    vfprintf(stderr, fmt, ap);
    fprintf(stderr, "\n");
    va_end(ap);
    _exit(2);
}

// ---------------------------------------------------------------------------
// A request: its fields, in order, each with a NUL after the value.

#define MAX_FIELDS 128
typedef struct {
    const char *cmd;
    int n;
    struct { const char *key, *value; size_t len; } f[MAX_FIELDS];
} request_t;

static const char *get(const request_t *r, const char *key, size_t *len)
{
    for (int i = 0; i < r->n; i++)
        if (strcmp(r->f[i].key, key) == 0) {
            if (len)
                *len = r->f[i].len;
            return r->f[i].value;
        }
    return NULL;
}

static const char *need(const request_t *r, const char *key)
{
    const char *v = get(r, key, NULL);
    if (!v)
        svc_die("%s without %s", r->cmd, key);
    return v;
}

static long get_int(const request_t *r, const char *key)
{
    const char *v = get(r, key, NULL);
    return v ? strtol(v, NULL, 10) : 0;
}

// ---------------------------------------------------------------------------
// readmark.svc (required since ptt/pttbbs e0f8b7c8): it keeps no marks for
// tester, so every post is unread until opened. What is saved is not kept.

static const char *readmark_svc(const request_t *r, svcmsg_t *out)
{
    (void)out;
    if (strcmp(r->cmd, "BBS_GET_UNREAD_BOARDS") != 0 &&
        strcmp(r->cmd, "BBS_GET_BOARD_READ_MARKS") != 0 &&
        strcmp(r->cmd, "BBS_SAVE_READ_MARKS") != 0)
        svc_die("no answer to %s of readmark.svc", r->cmd);
    return NULL;
}

// ---------------------------------------------------------------------------
// person.svc keeps the accounts (ptt/pttbbs a99d0180) and whom each blocks (58307d92).
// An account here is its entry of the person SHM, which driver.c makes, of a user who
// has logged in for long and set nothing. Nobody blocks anybody.

static const char *person_svc(const request_t *r, svcmsg_t *out)
{
    person_shm_entry_t e;
    if (!person_shm_get((uint32_t)strtoul(need(r, "id"), NULL, 10), &e))
        return "couldnt_find_person";
    if (strcmp(r->cmd, "GET_ACCOUNT") == 0) {
        svcmsg_add_int(out, "id", e.person_id);
        svcmsg_add_str(out, "name", e.userid);
        svcmsg_add_int(out, "published_at", e.published);
        svcmsg_add_int(out, "bbs_userlevel", e.bbs_userlevel);
        svcmsg_add_int(out, "bbs_numlogindays", 1000);
        svcmsg_add_int(out, "bbs_lastlogin", time(NULL));
    } else if (strcmp(r->cmd, "BLOCKS") != 0) {
        svc_die("no answer to %s of person.svc", r->cmd);
    }
    return NULL;
}

// ---------------------------------------------------------------------------
// bof.svc has the rules, who may do what (ptt/pttbbs c26e5c70; unreachable, all
// is denied). These are those of site/policy/policy.go for what the seeds have:
// tester, a verified user who is no staff and moderates nothing, on boards
// without a level or limits that hide nothing and mute nobody. Anything else in
// a seed needs its rule here first, and says so.

static void must_be_tester(const request_t *r)
{
    if (strcmp(need(r, "user"), pwcuser.userid) != 0)
        svc_die("%s asked for %s", r->cmd, need(r, "user"));
    if ((pwcuser.userlevel & (PERM_BASIC | PERM_ACCEPTED | PERM_POST)) !=
            (PERM_BASIC | PERM_ACCEPTED | PERM_POST) ||
        pwcuser.userlevel & ~(PERM_BASIC | PERM_ACCEPTED | PERM_POST |
                              PERM_CHAT | PERM_PAGE | PERM_READMAIL))
        svc_die("bof.svc here has no rules for userlevel %x", pwcuser.userlevel);
}

static const boardheader_t *plain_board(int bid)
{
    if (bid < 1 || bid > SHM->Bnumber)
        svc_die("bof.svc asked about board %d", bid);
    const boardheader_t *bh = &SHM->bcache[bid - 1];
    if (bh->brdattr & ~BRD_NOREPLY || bh->level || bh->post_limit_logins ||
        bh->post_limit_badpost || strcasecmp(bh->brdname, BN_SECURITY) == 0 ||
        strcasecmp(bh->brdname, BN_ALLPOST) == 0)
        svc_die("bof.svc here has no rules for board %s", bh->brdname);
    for (int i = 0; i < MAX_BMs; i++)
        if (pwcuser.person_id && user_person(&bh->moderators[i]) == pwcuser.person_id)
            svc_die("bof.svc here has no rules for a moderator, of %s", bh->brdname);
    return bh;
}

typedef struct { bof_error_t error; bof_denial_t why; } verdict_t;
#define ALLOWED ((verdict_t){ BOF_OK, BOF_DENIED_NONE })
#define DENY(why, error) ((verdict_t){ BOF_ERR_##error, BOF_DENIED_##why })

static verdict_t can_comment(const request_t *r)
{
    if (!get(r, "creator_name", NULL))
        return DENY(DELETED, COULDNT_FIND_POST);
    if (get_int(r, "hidden"))
        return DENY(NO_COMMENTS, LOCKED);
    if (get_int(r, "locked"))
        return DENY(NO_COMMENTS, BBS_NOT_ALLOWED);
    if (get_int(r, "deleted"))
        return DENY(DELETED, COULDNT_FIND_POST);
    return ALLOWED;
}

// As Can() of policy.go.
static verdict_t can(const request_t *r, const char *name)
{
    const int bid = (int)get_int(r, "bbs_board_id");
    const char *creator = get(r, "creator_name", NULL);
    const char *person = get(r, "person_name", NULL);
    person_shm_entry_t to;
    bof_ability_t a = BOF_CAN_NOTHING + 1;

    while (a < BOF_NUM_ABILITIES && strcmp(bof_ability_name(a), name) != 0)
        a++;
    if (bid)
        plain_board(bid);

    switch (a) {
    case BOF_CAN_SEE_COMMUNITY:
    case BOF_CAN_CREATE_POST:
    case BOF_CAN_BBS_SIGN_PETITION:
        return bid ? ALLOWED : DENY(NO_COMMUNITY, COULDNT_FIND_COMMUNITY);
    case BOF_CAN_CREATE_COMMENT:
    case BOF_CAN_CREATE_POST_LIKE:
        return bid ? can_comment(r) : DENY(NO_COMMUNITY, COULDNT_FIND_COMMUNITY);
    case BOF_CAN_EDIT_POST:
    case BOF_CAN_DELETE_POST:
        return creator && strcasecmp(creator, pwcuser.userid) == 0 &&
                       get_int(r, "published_at") >= pwcuser.firstlogin
                   ? ALLOWED : DENY(ROLE, NO_POST_EDIT_ALLOWED);
    case BOF_CAN_CREATE_PRIVATE_MESSAGE:
    case BOF_CAN_CREATE_GROUP_PRIVATE_MESSAGE:
        if (time4_days_elapsed(time(NULL), pwcuser.firstlogin) < MAIL_MIN_ACCOUNT_DAYS)
            return DENY(TOO_NEW, BBS_NOT_ALLOWED);
        if (person && (!person_shm_find_name(person, &to) ||
                       !(to.bbs_userlevel & PERM_READMAIL)))
            return DENY(RECIPIENT, BBS_NOT_ALLOWED);
        return ALLOWED;
    case BOF_CAN_BBS_VOTE_POLL:
        return ALLOWED;
    case BOF_CAN_EDIT_PERSON:
        return person && strcasecmp(person, pwcuser.userid) == 0
                   ? ALLOWED : DENY(ROLE, NOT_AN_ADMIN);
    case BOF_CAN_MODERATE_COMMUNITY:
        return DENY(ROLE, NOT_A_MODERATOR);
    case BOF_CAN_BBS_ANNOUNCE:
    case BOF_CAN_BBS_SEE_HIDDEN_GEM:
    case BOF_CAN_BBS_REGISTER_BY_EMAIL: // verified already
    case BOF_CAN_APPROVE_REGISTRATION_APPLICATION:
        return DENY(ROLE, BBS_NOT_ALLOWED);
    case BOF_CAN_EDIT_COMMUNITY:
    case BOF_CAN_CREATE_COMMUNITY:
    case BOF_CAN_REMOVE_COMMUNITY:
    case BOF_CAN_ADD_MOD_TO_COMMUNITY:
    case BOF_CAN_PURGE_PERSON:
    case BOF_CAN_LIST_REPORTS:
    case BOF_CAN_GET_MODLOG:
    case BOF_CAN_SEE_IP:
    case BOF_CAN_ADMINISTER_PERSON:
    case BOF_CAN_ADD_ADMIN:
    case BOF_CAN_BBS_HIDE_POST:
    case BOF_CAN_BBS_RENAME_COMMUNITY:
    case BOF_CAN_BBS_REBUILD_COMMUNITY:
    case BOF_CAN_BBS_LINK_COMMUNITY:
    case BOF_CAN_BBS_REMOVE_PETITION:
    case BOF_CAN_MANAGE_COMMUNITY_SETTINGS:
    case BOF_CAN_SET_COMMUNITY_SLOW_MODE:
    case BOF_CAN_ADMINISTER_COMMUNITY:
    case BOF_CAN_BBS_QUERY_LOGINS:
    case BOF_CAN_BBS_EDIT_XFILES:
    case BOF_CAN_BBS_SEARCH_USERS:
    case BOF_CAN_BBS_VERIFY_SEARCH:
    case BOF_CAN_BBS_VIOLATE_LAW:
        return DENY(ROLE, NOT_AN_ADMIN);
    default:
        break;
    }
    // One that upstream added. user_may() asks for all of them at once, so it
    // may be of no screen here: denied, as policy.go does with one it does not
    // know. Asked for alone, a screen depends on it.
    int asked = 0;
    for (int i = 0; i < r->n; i++)
        asked += strcmp(r->f[i].key, "ability") == 0;
    if (asked == 1)
        svc_die("bof.svc here has no rule for %s", name);
    return DENY(ROLE, BBS_NOT_ALLOWED);
}

static const char *bof_svc(const request_t *r, svcmsg_t *out)
{
    if (strcmp(r->cmd, "BBS_CHECK_ABILITIES") == 0) {
        must_be_tester(r);
        for (int i = 0; i < r->n; i++) {
            if (strcmp(r->f[i].key, "ability") != 0)
                continue;
            verdict_t v = can(r, r->f[i].value);
            svcmsg_add_str(out, "error", v.error == BOF_OK ? "" : bof_error_name(v.error));
            svcmsg_add_str(out, "why", bof_denial_name(v.why));
        }
    } else if (strcmp(r->cmd, "BBS_GET_COMMUNITY_ACCESS") == 0) {
        uint8_t access[MAX_BOARD];
        must_be_tester(r);
        for (int i = 0; i < SHM->Bnumber; i++) {
            plain_board(i + 1);
            access[i] = ACCESS_SEE;
        }
        svcmsg_add(out, "access", access, SHM->Bnumber);
        svcmsg_add_int(out, "complete", 1);
    } else {
        svc_die("no answer to %s of bof.svc", r->cmd);
    }
    return NULL;
}

// ---------------------------------------------------------------------------
// mailbox.svc keeps the mailboxes (always since ptt/pttbbs bfc56ef2). Its cache,
// home/<c>/<id>/.DIR and the M.* files, is what mbbsd lists mails from, and here
// it is all there is: the seed writes the mails there, and the commands read and
// change them as bof/service/mailbox/store/ops.go does (no trash).

#define MAIL_MODES (FILE_READ | FILE_MARKED | FILE_REPLIED | FILE_MULTI)
#define MAX_MAILS 32
#define MAX_TEXT (256 * 1024)

static int load_mails(const char *box, fileheader_t *fh)
{
    char dir[PATHLEN];
    sethomedir(dir, box);
    FILE *fp = fopen(dir, "r");
    if (!fp)
        return 0;
    size_t n = fread(fh, sizeof(*fh), MAX_MAILS, fp);
    if (fgetc(fp) != EOF)
        svc_die("too many mails of %s", box);
    fclose(fp);
    return (int)n;
}

static void save_mails(const char *box, const fileheader_t *fh, int n)
{
    char dir[PATHLEN];
    sethomedir(dir, box);
    FILE *fp = fopen(dir, "w");
    if (!fp || fwrite(fh, sizeof(*fh), n, fp) != (size_t)n || fclose(fp) != 0)
        svc_die("cannot write the mails of %s", box);
}

static int find_mail(const fileheader_t *fh, int n, const char *file)
{
    for (int i = 0; i < n; i++)
        if (strcmp(fh[i].filename, file) == 0)
            return i;
    return -1;
}

static long mail_bytes(const char *box, const char *file)
{
    char path[PATHLEN];
    struct stat st;
    sethomefile(path, box, file);
    if (stat(path, &st) < 0)
        svc_die("no file of mail %s of %s", file, box);
    return (long)st.st_size;
}

// The content as the file has it. Static: one connection at a time.
static const char *mail_text(const char *box, const char *file, size_t *len)
{
    static char text[MAX_TEXT];
    char path[PATHLEN];
    sethomefile(path, box, file);
    FILE *fp = fopen(path, "r");
    if (!fp)
        svc_die("no file of mail %s of %s", file, box);
    *len = fread(text, 1, sizeof(text) - 1, fp);
    if (fgetc(fp) != EOF)
        svc_die("mail %s is too long", file);
    text[*len] = 0;
    fclose(fp);
    return text;
}

// A mail as store/record.go#AddTo sends it. The seed has no creator, so it is the
// owner, as for one imported from a home (admin.go#ownerUserid).
static void add_mail(svcmsg_t *out, const char *box, const fileheader_t *fh, int i,
                     const char *creator, const char *recipient)
{
    bof_post_t p;
    bof_post_import_stored(&p, fh);
    svcmsg_add_int(out, "id", i + 1);
    svcmsg_add_str(out, "bbs_mailbox", box);
    svcmsg_add_str(out, "bbs_mail_file", fh->filename);
    svcmsg_add_str(out, "name", p.name);
    svcmsg_add_str(out, "bbs_owner", p.creator_name);
    svcmsg_add_str(out, "creator_name",
                   creator ? creator : is_validuserid(p.creator_name) ? p.creator_name : "");
    svcmsg_add_str(out, "recipient_name", recipient);
    svcmsg_add_int(out, "published_at", fh->modified);
    svcmsg_add_int(out, "updated_at", 0);
    svcmsg_add_int(out, "deleted_at", 0);
    svcmsg_add_str(out, "bbs_deleted_by", "");
    svcmsg_add_str(out, "bbs_date", p.bbs_date);
    svcmsg_add_int(out, "bbs_modes", fh->filemode & MAIL_MODES);
    svcmsg_add_int(out, "bbs_money", (uint32_t)fh->money);
    svcmsg_add_int(out, "bbs_bytes", mail_bytes(box, fh->filename));
}

// Create() of ops.go: the file, then the record at the end of .DIR.
static void create_mail(const request_t *r, const char *box, svcmsg_t *out)
{
    static int serial = 0;
    fileheader_t fh[MAX_MAILS + 1];
    char path[PATHLEN];
    const char *text, *copy = get(r, "bbs_copy_mail_file", NULL);
    size_t len;
    int n = load_mails(box, fh);
    const time_t at = time(NULL);

    if (n >= MAX_MAILS)
        svc_die("too many mails of %s", box);
    if (copy && *copy) {
        text = mail_text(need(r, "bbs_copy_mailbox"), copy, &len);
    } else {
        static char stored[MAX_TEXT];
        text = need(r, "content");
        get(r, "content", &len);
        if (len >= sizeof(stored))
            svc_die("a mail of %zu bytes", len);
        SERVICE_TO_STORAGE_N(text, len, stored, sizeof(stored));
        text = stored;
        len = strlen(stored);
    }

    bof_post_t p;
    memset(&p, 0, sizeof(p));
    serial++;
    snprintf(p.bbs_post_file, sizeof(p.bbs_post_file), "M.%ld.A.%03X", (long)at + serial, serial);
    STRLCPY(p.name, need(r, "name"));
    STRLCPY(p.creator_name, need(r, "bbs_owner"));
    struct tm tm;
    localtime_r(&at, &tm);
    snprintf(p.bbs_date, sizeof(p.bbs_date), "%2d/%02d", tm.tm_mon + 1, tm.tm_mday); // svctext.ListDate
    p.updated_at = at;
    p.bbs_money = (int)get_int(r, "bbs_money");
    p.bbs_modes = get_int(r, "bbs_modes") & MAIL_MODES;
    memset(&fh[n], 0, sizeof(fh[n]));
    bof_post_export_stored(&fh[n], &p);

    sethomefile(path, box, fh[n].filename);
    FILE *fp = fopen(path, "w");
    if (!fp || fwrite(text, 1, len, fp) != len || fclose(fp) != 0)
        svc_die("cannot write mail %s of %s", fh[n].filename, box);
    save_mails(box, fh, n + 1);
    add_mail(out, box, &fh[n], n, need(r, "creator_name"), need(r, "recipient_name"));
}

static const char *mailbox_svc(const request_t *r, svcmsg_t *out)
{
    fileheader_t fh[MAX_MAILS];
    const char *box = need(r, "bbs_mailbox");
    const char *file = get(r, "bbs_mail_file", NULL);
    int n = load_mails(box, fh), i = file ? find_mail(fh, n, file) : -1;

    if (strcmp(r->cmd, "CREATE_PRIVATE_MESSAGE") == 0) {
        create_mail(r, box, out);
    } else if (strcmp(r->cmd, "GET_PRIVATE_MESSAGES") == 0) {
        const int unread_only = get_int(r, "unread_only") != 0;
        const long offset = get_int(r, "offset"), limit = get_int(r, "limit");
        long total = 0;
        if (get_int(r, "bbs_trash"))
            n = 0;
        for (i = 0; i < n; i++)
            total += !unread_only || !(fh[i].filemode & FILE_READ);
        svcmsg_add_int(out, "total", total);
        for (i = 0, total = 0; i < n; i++) {
            if (unread_only && fh[i].filemode & FILE_READ)
                continue;
            if (total >= offset && (limit <= 0 || total < offset + limit))
                add_mail(out, box, &fh[i], i, NULL, box);
            total++;
        }
    } else if (strcmp(r->cmd, "BBS_STAT_MAILBOX") == 0) {
        long bytes = 0;
        int unread = 0;
        for (i = 0; i < n; i++) {
            bytes += mail_bytes(box, fh[i].filename);
            unread += !(fh[i].filemode & FILE_READ);
        }
        svcmsg_add_int(out, "mails", n);
        svcmsg_add_int(out, "unread", unread);
        svcmsg_add_int(out, "bbs_bytes", bytes);
        svcmsg_add_int(out, "trash", 0);
    } else if (strcmp(r->cmd, "MARK_PRIVATE_MESSAGE_AS_READ") == 0) {
        const int all = strcmp(need(r, "bbs_mail_file"), "*") == 0;
        const int read = get_int(r, "read") != 0;
        int changed = 0;
        if (!all && i < 0)
            return MAILBOX_ERR_NOT_FOUND;
        for (int k = 0; k < n; k++)
            if ((all || k == i) && !!(fh[k].filemode & FILE_READ) != read) {
                fh[k].filemode ^= FILE_READ;
                changed++;
            }
        if (changed)
            save_mails(box, fh, n);
        svcmsg_add_int(out, "count", changed);
    } else if (strcmp(r->cmd, "BBS_SET_MAIL_MODES") == 0) {
        if (i < 0)
            return MAILBOX_ERR_NOT_FOUND;
        fh[i].filemode = (fh[i].filemode & ~get_int(r, "clear")) |
                         (get_int(r, "set") & MAIL_MODES);
        save_mails(box, fh, n);
        add_mail(out, box, &fh[i], i, NULL, box);
    } else if (strcmp(r->cmd, "BBS_GET_CACHED_PRIVATE_MESSAGE") == 0) {
        // PTT's gives a file shared by every reader; the one in the home says
        // the same.
        char path[PATHLEN];
        if (i < 0)
            return MAILBOX_ERR_NOT_FOUND;
        sethomefile(path, box, fh[i].filename);
        svcmsg_add_str(out, "path", path);
        svcmsg_add_int(out, "bbs_bytes", mail_bytes(box, fh[i].filename));
    } else {
        svc_die("no answer to %s of mailbox.svc", r->cmd);
    }
    return NULL;
}

// ---------------------------------------------------------------------------
// The connections

typedef const char *(*service_t)(const request_t *r, svcmsg_t *out); // the name of an error, or NULL

static const struct { const char *socket; service_t answer; } SERVICES[] = {
    { GET_SVC_SOCKET(readmark), readmark_svc },
    { GET_SVC_SOCKET(person), person_svc },
    { GET_SVC_SOCKET(bof), bof_svc },
    { GET_SVC_SOCKET(mailbox), mailbox_svc },
};

typedef struct { service_t answer; int fd; } conn_t;

static void read_all(int fd, char *buf, size_t n)
{
    while (n) {
        ssize_t r = __real_read(fd, buf, n);
        if (r <= 0)
            svc_die("a request ended early");
        buf += r;
        n -= r;
    }
}

static void *serve(void *arg)
{
    conn_t c = *(conn_t *)arg;
    free(arg);
    char line[128];
    size_t n = 0;
    while (n < sizeof(line) - 1) {
        read_all(c.fd, line + n, 1);
        if (line[n] == '\n')
            break;
        n++;
    }
    line[n] = 0;
    char *sp = strchr(line, ' ');
    if (!sp)
        svc_die("bad request %s", line);
    *sp = 0;
    size_t size = strtoul(sp + 1, NULL, 10);
    char *body = malloc(size + 1);
    if (!body)
        svc_die("malloc");
    read_all(c.fd, body, size);

    request_t *r = calloc(1, sizeof(*r));
    if (!r)
        svc_die("calloc");
    r->cmd = line;
    for (char *p = body, *end = body + size; p < end;) {
        char *nl = memchr(p, '\n', end - p);
        char *len = nl ? memchr(p, ' ', nl - p) : NULL;
        if (!len || r->n == MAX_FIELDS)
            svc_die("bad fields of %s", r->cmd);
        *len = *nl = 0;
        size_t m = strtoul(len + 1, NULL, 10);
        if (m >= (size_t)(end - nl - 1))
            svc_die("bad fields of %s", r->cmd);
        r->f[r->n].key = p;
        r->f[r->n].value = nl + 1;
        r->f[r->n++].len = m;
        nl[1 + m] = 0;
        p = nl + 1 + m + 1;
    }

    svcmsg_t out = { 0 };
    const char *error = c.answer(r, &out);
    if (error) {
        svcmsg_free(&out);
        svcmsg_add_str(&out, "error", error);
    }
    if (out.failed)
        svc_die("no memory for the answer to %s", r->cmd);
    int k = snprintf(line, sizeof(line), "%s %zu\n", error ? "ERR" : "OK", out.len);
    if (towrite(c.fd, line, k) != k || towrite(c.fd, out.buf, out.len) != (int)out.len)
        svc_die("an answer was not taken");
    close(c.fd);
    svcmsg_free(&out);
    free(r);
    free(body);
    return NULL;
}

int __real_toconnect3(const char *addr, int timeout, int microseconds);

// mbbsd waits for the answer, so there is one thread at a time and what it
// reads of mbbsd's state does not change meanwhile.
int __wrap_toconnect3(const char *addr, int timeout, int microseconds)
{
    for (size_t i = 0; i < ARRAY_SIZE(SERVICES); i++) {
        if (strcmp(addr, SERVICES[i].socket) != 0)
            continue;
        int sv[2];
        pthread_t t;
        conn_t *c = malloc(sizeof(*c));
        if (!c || socketpair(AF_UNIX, SOCK_STREAM, 0, sv) < 0)
            svc_die("socketpair");
        *c = (conn_t){ SERVICES[i].answer, sv[1] };
        if (pthread_create(&t, NULL, serve, c) != 0 || pthread_detach(t) != 0)
            svc_die("pthread_create");
        return sv[0];
    }
    return __real_toconnect3(addr, timeout, microseconds);
}

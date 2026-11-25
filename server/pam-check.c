#define _GNU_SOURCE
#include <security/pam_appl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int converse(int count, const struct pam_message **messages,
                    struct pam_response **result, void *password) {
    struct pam_response *replies = calloc(count, sizeof(*replies));
    if (!replies) return PAM_BUF_ERR;
    int status = PAM_SUCCESS;
    for (int i = 0; i < count; ++i) {
        switch (messages[i]->msg_style) {
        case PAM_PROMPT_ECHO_OFF:
            replies[i].resp = strdup(password);
            if (!replies[i].resp) status = PAM_BUF_ERR;
            break;
        case PAM_TEXT_INFO:
        case PAM_ERROR_MSG:
            break;
        default:
            status = PAM_CONV_ERR;
        }
        if (status != PAM_SUCCESS) {
            for (int j = 0; j <= i; ++j) {
                if (replies[j].resp) explicit_bzero(replies[j].resp, strlen(replies[j].resp));
                free(replies[j].resp);
            }
            free(replies);
            return status;
        }
    }
    *result = replies;
    return PAM_SUCCESS;
}

int main(int argc, char **argv) {
    char password[1025] = {0};
    if (argc != 2) return 1;
    size_t length = fread(password, 1, sizeof(password), stdin);
    if (!length || length >= sizeof(password) || ferror(stdin) || memchr(password, 0, length)) return 1;
    struct pam_conv conversation = {converse, password};
    pam_handle_t *handle = NULL;
    int status = pam_start("cld-os", argv[1], &conversation, &handle);
    if (status == PAM_SUCCESS) status = pam_authenticate(handle, PAM_DISALLOW_NULL_AUTHTOK);
    if (status == PAM_SUCCESS) status = pam_acct_mgmt(handle, PAM_DISALLOW_NULL_AUTHTOK);
    const void *account = NULL;
    if (status == PAM_SUCCESS) status = pam_get_item(handle, PAM_USER, &account);
    if (status == PAM_SUCCESS && (!account || strcmp(account, argv[1]))) status = PAM_USER_UNKNOWN;
    if (handle) pam_end(handle, status);
    explicit_bzero(password, sizeof(password));
    return status == PAM_SUCCESS ? 0 : 1;
}

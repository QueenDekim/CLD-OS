#define _GNU_SOURCE
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>
#include <xkbcommon/xkbcommon.h>
#include "virtual-keyboard-client.h"
#include "virtual-pointer-client.h"

struct globals {
    struct zwp_virtual_keyboard_manager_v1 *manager;
    struct zwlr_virtual_pointer_manager_v1 *pointers;
    struct wl_seat *seat;
};

static void global(void *data, struct wl_registry *registry, uint32_t name,
                   const char *interface, uint32_t version) {
    struct globals *globals = data;
    (void)version;
    if (strcmp(interface, wl_seat_interface.name) == 0 && !globals->seat) {
        globals->seat = wl_registry_bind(registry, name, &wl_seat_interface, 1);
    } else if (strcmp(interface, zwp_virtual_keyboard_manager_v1_interface.name) == 0) {
        globals->manager = wl_registry_bind(registry, name, &zwp_virtual_keyboard_manager_v1_interface, 1);
    } else if (strcmp(interface, zwlr_virtual_pointer_manager_v1_interface.name) == 0) {
        globals->pointers = wl_registry_bind(registry, name, &zwlr_virtual_pointer_manager_v1_interface, 1);
    }
}

static void global_remove(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data;
    (void)registry;
    (void)name;
}

static const struct wl_registry_listener listeners = {global, global_remove};

static uint32_t milliseconds(void) {
    struct timespec time;
    clock_gettime(CLOCK_MONOTONIC, &time);
    return (uint32_t)(time.tv_sec * 1000ULL + time.tv_nsec / 1000000);
}

static bool send_keymap(struct zwp_virtual_keyboard_v1 *keyboard, struct xkb_keymap *keymap) {
    char *text = xkb_keymap_get_as_string(keymap, XKB_KEYMAP_FORMAT_TEXT_V1);
    int fd = memfd_create("cld-keymap", MFD_CLOEXEC);
    size_t size = text ? strlen(text) + 1 : 0;
    bool ok = fd >= 0 && size && write(fd, text, size) == (ssize_t)size;
    if (ok) {
        zwp_virtual_keyboard_v1_keymap(keyboard, WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1, fd, size);
    }
    if (fd >= 0) {
        close(fd);
    }
    free(text);
    return ok;
}

static void send_modifiers(struct zwp_virtual_keyboard_v1 *keyboard, struct xkb_state *state, unsigned int group) {
    zwp_virtual_keyboard_v1_modifiers(keyboard,
        xkb_state_serialize_mods(state, XKB_STATE_MODS_DEPRESSED),
        xkb_state_serialize_mods(state, XKB_STATE_MODS_LATCHED),
        xkb_state_serialize_mods(state, XKB_STATE_MODS_LOCKED), group);
}

static bool send_input(const char *line, struct zwp_virtual_keyboard_v1 *keyboard,
                       struct zwlr_virtual_pointer_v1 *pointer, struct xkb_state *state) {
    unsigned int key, pressed, group, x, y, width, height, axis;
    int dx, dy, steps;
    uint32_t time = milliseconds();
    switch (line[0]) {
    case 'k':
        if (sscanf(line + 1, "%u %u %u", &key, &pressed, &group) != 3 || key > 255 || pressed > 1 || group > 1) {
            return false;
        }
        xkb_state_update_mask(state, xkb_state_serialize_mods(state, XKB_STATE_MODS_DEPRESSED),
                             xkb_state_serialize_mods(state, XKB_STATE_MODS_LATCHED),
                             xkb_state_serialize_mods(state, XKB_STATE_MODS_LOCKED), 0, 0, group);
        send_modifiers(keyboard, state, group);
        zwp_virtual_keyboard_v1_key(keyboard, time, key, pressed);
        xkb_state_update_key(state, key + 8, pressed ? XKB_KEY_DOWN : XKB_KEY_UP);
        send_modifiers(keyboard, state, group);
        return true;
    case 'a':
        if (sscanf(line + 1, "%u %u %u %u", &x, &y, &width, &height) != 4 ||
            width == 0 || height == 0 || x >= width || y >= height) {
            return false;
        }
        zwlr_virtual_pointer_v1_motion_absolute(pointer, time, x, y, width, height);
        break;
    case 'm':
        if (sscanf(line + 1, "%d %d", &dx, &dy) != 2 || dx < -32767 || dx > 32767 || dy < -32767 || dy > 32767) {
            return false;
        }
        zwlr_virtual_pointer_v1_motion(pointer, time, wl_fixed_from_int(dx), wl_fixed_from_int(dy));
        break;
    case 'b':
        if (sscanf(line + 1, "%u %u", &key, &pressed) != 2 || key < 272 || key > 274 || pressed > 1) {
            return false;
        }
        zwlr_virtual_pointer_v1_button(pointer, time, key, pressed);
        break;
    case 's':
        if (sscanf(line + 1, "%u %d", &axis, &steps) != 2 || axis > 1 || (steps != 1 && steps != -1)) {
            return false;
        }
        zwlr_virtual_pointer_v1_axis_source(pointer, WL_POINTER_AXIS_SOURCE_WHEEL);
        zwlr_virtual_pointer_v1_axis_discrete(pointer, time, axis, wl_fixed_from_int(steps * 15), steps);
        break;
    default:
        return false;
    }
    zwlr_virtual_pointer_v1_frame(pointer);
    return true;
}

int main(void) {
    struct wl_display *display = wl_display_connect(NULL);
    if (!display) {
        return EXIT_FAILURE;
    }
    struct globals globals = {0};
    struct wl_registry *registry = wl_display_get_registry(display);
    wl_registry_add_listener(registry, &listeners, &globals);
    if (wl_display_roundtrip(display) < 0 || !globals.manager || !globals.pointers || !globals.seat) {
        return EXIT_FAILURE;
    }
    struct zwp_virtual_keyboard_v1 *keyboard = zwp_virtual_keyboard_manager_v1_create_virtual_keyboard(
        globals.manager, globals.seat);
    /* A headless seat advertises pointer capability only when it has a device. */
    struct zwlr_virtual_pointer_v1 *pointer = zwlr_virtual_pointer_manager_v1_create_virtual_pointer(
        globals.pointers, globals.seat);
    const struct xkb_rule_names rules = {.rules = "evdev", .model = "pc105", .layout = "us,ru"};
    struct xkb_context *context = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
    struct xkb_keymap *keymap = xkb_keymap_new_from_names(context, &rules, XKB_KEYMAP_COMPILE_NO_FLAGS);
    if (!keymap || !send_keymap(keyboard, keymap)) {
        return EXIT_FAILURE;
    }
    struct xkb_state *state = xkb_state_new(keymap);
    if (!state || wl_display_roundtrip(display) < 0) {
        return EXIT_FAILURE;
    }
    puts("ready");
    fflush(stdout);
    char line[128];
    while (fgets(line, sizeof(line), stdin)) {
        if (!send_input(line, keyboard, pointer, state)) {
            return EXIT_FAILURE;
        }
        if (wl_display_flush(display) < 0) {
            break;
        }
    }
    zwp_virtual_keyboard_v1_destroy(keyboard);
    zwlr_virtual_pointer_v1_destroy(pointer);
    wl_registry_destroy(registry);
    wl_display_flush(display);
    wl_display_disconnect(display);
    xkb_state_unref(state);
    xkb_keymap_unref(keymap);
    xkb_context_unref(context);
    return EXIT_SUCCESS;
}

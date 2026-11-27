#include <xorg-server.h>
#include <X11/extensions/XI.h>
#include <X11/extensions/XI2.h>
#include <arpa/inet.h>
#include <errno.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>
#include <exevents.h>
#include <input.h>
#include <xf86.h>
#include <xf86Module.h>
#include <xf86Xinput.h>
#include <xserver-properties.h>

enum {
    CONTACT_BEGIN = 1, CONTACT_UPDATE, CONTACT_END,
    AXIS_MAX = 65535, MAX_CONTACTS = 16
};

/* The socket is inherited from the workspace worker and has no filesystem name. */
static void read_contacts(InputInfoPtr info)
{
    ValuatorMask *axes = info->private;
    for (unsigned int index = 0; index < 64; index++) {
        uint32_t packet[4];
        ssize_t bytes = recv(info->fd, packet, sizeof(packet), MSG_DONTWAIT | MSG_TRUNC);
        if (bytes < 0) {
            if (errno == EINTR)
                continue;
            return;
        }
        if (bytes != sizeof(packet))
            continue;

        uint32_t phase = ntohl(packet[0]);
        uint32_t id = ntohl(packet[1]);
        uint32_t x = ntohl(packet[2]);
        uint32_t y = ntohl(packet[3]);
        if (phase < CONTACT_BEGIN || phase > CONTACT_END || !id || x > AXIS_MAX || y > AXIS_MAX)
            continue;

        const uint16_t events[] = {XI_TouchBegin, XI_TouchUpdate, XI_TouchEnd};
        valuator_mask_set(axes, 0, x);
        valuator_mask_set(axes, 1, y);
        xf86PostTouchEvent(info->dev, id, events[phase - CONTACT_BEGIN], 0, axes);
    }
}

static int device_control(DeviceIntPtr device, int mode)
{
    InputInfoPtr info = device->public.devicePrivate;
    switch (mode) {
    case DEVICE_INIT: {
        Atom axes[] = {XIGetKnownProperty(AXIS_LABEL_PROP_ABS_MT_POSITION_X),
                       XIGetKnownProperty(AXIS_LABEL_PROP_ABS_MT_POSITION_Y)};
        Atom button = XIGetKnownProperty(BTN_LABEL_PROP_BTN_LEFT);
        CARD8 mapping[] = {0, 1};
        if (!InitButtonClassDeviceStruct(device, 1, &button, mapping) ||
            !InitValuatorClassDeviceStruct(device, 2, axes, GetMotionHistorySize(), Absolute) ||
            !xf86InitValuatorAxisStruct(device, 0, axes[0], 0, AXIS_MAX, 0, 0, 0, Absolute) ||
            !xf86InitValuatorAxisStruct(device, 1, axes[1], 0, AXIS_MAX, 0, 0, 0, Absolute) ||
            !InitTouchClassDeviceStruct(device, MAX_CONTACTS, XIDirectTouch, 2))
            return BadAlloc;
        break;
    }
    case DEVICE_ON:
        xf86AddEnabledDevice(info);
        device->public.on = TRUE;
        (void) send(info->fd, "R", 1, MSG_DONTWAIT | MSG_NOSIGNAL);
        break;
    case DEVICE_OFF:
    case DEVICE_CLOSE:
        if (device->public.on)
            xf86RemoveEnabledDevice(info);
        device->public.on = FALSE;
        break;
    }
    return Success;
}

static int pre_init(InputDriverPtr driver, InputInfoPtr info, int flags)
{
    (void) driver;
    (void) flags;
    const char *value = getenv("CLD_TOUCH_FD");
    if (!value || !*value)
        return BadValue;
    char *end;
    long fd = strtol(value, &end, 10);
    int type;
    socklen_t length = sizeof(type);
    if (*end || fd < 3 || fd > INT_MAX || getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &length) || type != SOCK_DGRAM)
        return BadValue;

    info->private = valuator_mask_new(2);
    if (!info->private)
        return BadAlloc;
    info->fd = fd;
    info->type_name = XI_TOUCHSCREEN;
    info->device_control = device_control;
    info->read_input = read_contacts;
    return Success;
}

static void uninit(InputDriverPtr driver, InputInfoPtr info, int flags)
{
    (void) driver;
    ValuatorMask *axes = info->private;
    valuator_mask_free(&axes);
    info->private = NULL;
    close(info->fd);
    xf86DeleteInput(info, flags);
}

static InputDriverRec driver = {
    .driverVersion = 1,
    .driverName = "cldtouch",
    .PreInit = pre_init,
    .UnInit = uninit,
};

static pointer setup(pointer module, pointer options, int *error_major, int *error_minor)
{
    (void) options;
    (void) error_major;
    (void) error_minor;
    xf86AddInputDriver(&driver, module, 0);
    return module;
}

static XF86ModuleVersionInfo version = {
    "cldtouch", "CLD/OS", MODINFOSTRING1, MODINFOSTRING2,
    XORG_VERSION_CURRENT, 1, 0, 0, ABI_CLASS_XINPUT, ABI_XINPUT_VERSION,
    MOD_CLASS_XINPUT, {0, 0, 0, 0}
};

_X_EXPORT XF86ModuleData cldtouchModuleData = {&version, setup, NULL};

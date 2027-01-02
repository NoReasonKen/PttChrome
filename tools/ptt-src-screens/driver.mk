# Links the driver as upstream links mbbsd: with mbbsd's own Makefile, so that the
# objects, include paths, libraries and flags are upstream's at every commit.
# generate.sh runs it: make -C <pttbbs>/mbbsd -f <here>/driver.mk HERE=… OUT=… <OUT>/driver
include Makefile

# mbbsd's objects, main() renamed: driver.c has its own and calls the screens.
DRIVER_OBJS := $(OUT)/driver.o $(OUT)/services.o $(OUT)/mbbsd_nomain.o \
	       $(filter-out $(OBJDIR)/mbbsd.o,$(OBJS))
# What driver.c and services.c answer in place of a wait for a key or a service.
DRIVER_WRAPS := read select poll toconnect3 ipc_check_reconnect ipc_chatmsg_send

# Our sources are UTF-8 with the Big5 as escapes: no transcoding (clang_src.py and its
# flags), nor upstream's warnings.
DRIVER_CC := $(lastword $(CC)) $(filter-out -finput-charset=% -fexec-charset=% -Werror -M%,$(CFLAGS)) -w -O0

$(OUT)/%.o: $(HERE)/%.c | $(PROG)
	$(DRIVER_CC) -c $< -o $@

$(OUT)/mbbsd_nomain.o: $(PROG)
	objcopy --redefine-sym main=ptt_main $(OBJDIR)/mbbsd.o $@

# vers.c is written as $(PROG) is linked.
$(OUT)/driver: $(PROG) $(DRIVER_OBJS)
	$(DRIVER_CC) vers.c -o $@ $(DRIVER_OBJS) \
		$(DRIVER_WRAPS:%=-Wl,--wrap=%) $(LDFLAGS) $(LDLIBS)

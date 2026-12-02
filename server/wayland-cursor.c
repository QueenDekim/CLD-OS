/* Headless outputs have no hardware cursor plane. Leave the software cursor
 * out of the captured output because WebGUI draws the pointer locally.
 * The wlroots entry point changed when render passes were introduced.
 */
struct wlr_output;
struct wlr_render_pass;
struct pixman_region32;

void wlr_output_render_software_cursors(struct wlr_output *output, struct pixman_region32 *damage) {
    (void)output;
    (void)damage;
}

void wlr_output_add_software_cursors_to_render_pass(struct wlr_output *output, struct wlr_render_pass *pass,
        const struct pixman_region32 *damage) {
    (void)output;
    (void)pass;
    (void)damage;
}

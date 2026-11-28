#include "cell.h"
#include "../my-lab/ghost_codec.h"

/* Return zero for native RLE and one for a tagged block, even if invalid. */
unsigned try_lz4(uint8_t *out, const uint8_t *data, unsigned size, unsigned key)
{
    unsigned expected = legacy_lz4_size(data, size, key);
    if (!expected) return 0;
    uintptr_t address = (uintptr_t)out;
    if (expected > MAX_CELL_BYTES ||
        address < 0x18000000u || address > 0x18020000u - expected) return 1;
    if (!legacy_lz4_decode(out, data, size, expected, key))
        for (unsigned i = 0; i < expected; i++) out[i] = 0;
    return 1;
}

struct PlaydateChunk {
    uint32_t flags;
    uint8_t *bytes;
    uint32_t length, offset;
};

#define PLAY_SCENE_POINTER (LEGACY_CODEC ? 0x1801414cu : 0x18014214u)
extern unsigned native_play_callback(unsigned event, struct PlaydateChunk *chunk);

unsigned playdate_send(unsigned event, struct PlaydateChunk *chunk)
{
    const uint8_t *scene = *(const uint8_t *volatile *)PLAY_SCENE_POINTER;
    // Only the outgoing character section is converted. The native callback
    // still supplies the planet screenshot, metadata, and every other payload.
    if (event == 1 && scene && scene[0x40] == 1 && chunk && chunk->length &&
            chunk->offset < LAB_GHOST_SIZE && chunk->length <= LAB_GHOST_SIZE - chunk->offset) {
        uint8_t pages = 0;
        int result = ghost_convert_window((const uint8_t *)0x60e66000u, chunk->bytes,
                                          chunk->offset, chunk->length, 0, &pages, 0);
        if (result != GHOST_NATIVE) return result == GHOST_CONVERTED ? 0 : 3;
    }
    return native_play_callback(event, chunk);
}

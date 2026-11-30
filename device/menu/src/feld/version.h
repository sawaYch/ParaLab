/* Generated from device/menu/VERSION by gen_version.py. */
#ifndef PARALAB_VERSION_H
#define PARALAB_VERSION_H
#define PARALAB_VERSION "0.2.195"
#ifndef HOST
#ifdef __ELF__
#define PARALAB_VERSION_SECTION __attribute__((section(".plversion")))
#else
#define PARALAB_VERSION_SECTION
#endif
static const char paralab_version_tag[] __attribute__((used)) PARALAB_VERSION_SECTION = "PLVER:0.2.195";
#undef PARALAB_VERSION_SECTION
#endif
#endif

#include <stdint.h>
#if defined(__has_include) && __has_include(<jni.h>)
#include <jni.h>
#else
typedef int32_t jint;
typedef int64_t jlong;
typedef void *JNIEnv;
typedef void *jclass;
#define JNIEXPORT __attribute__((visibility("default")))
#define JNICALL
#endif
#include <CoreFoundation/CoreFoundation.h>
#include <IOSurface/IOSurface.h>
#include <OpenGL/OpenGL.h>
#include <OpenGL/gl3.h>

// Zero-copy macOS IOSurface <-> OpenGL GL_TEXTURE_RECTANGLE bridge for CSMC streaming.
// Binds an IOSurface directly to an OpenGL texture so glBlitFramebuffer writes & flips
// GPU-to-GPU straight into Apple VideoToolbox with zero glReadPixels and zero CPU copies.

static void addIntProp(CFMutableDictionaryRef dict, CFStringRef key, int32_t value) {
    CFNumberRef num = CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt32Type, &value);
    if (num) {
        CFDictionarySetValue(dict, key, num);
        CFRelease(num);
    }
}

JNIEXPORT jlong JNICALL Java_dev_csmc_client_stream_IOSurfaceNative_createAndBind(
        JNIEnv *env, jclass cls, jint width, jint height, jint texRectId) {
    (void)env;
    (void)cls;
    if (width <= 0 || height <= 0 || texRectId <= 0) return 0;

    CGLContextObj ctx = CGLGetCurrentContext();
    if (!ctx) return 0;

    // 16-byte aligned row stride for optimal Apple Silicon Media Engine DMA
    int32_t bytesPerRow = (int32_t)(((width * 4) + 15) & ~15);
    int32_t allocSize = bytesPerRow * height;
    int32_t pixelFormat = 'BGRA'; // kCVPixelFormatType_32BGRA

    CFMutableDictionaryRef props = CFDictionaryCreateMutable(
        kCFAllocatorDefault, 8, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    if (!props) return 0;

    addIntProp(props, kIOSurfaceWidth, width);
    addIntProp(props, kIOSurfaceHeight, height);
    addIntProp(props, kIOSurfaceBytesPerElement, 4);
    addIntProp(props, kIOSurfaceBytesPerRow, bytesPerRow);
    addIntProp(props, kIOSurfaceAllocSize, allocSize);
    addIntProp(props, kIOSurfacePixelFormat, pixelFormat);
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    CFDictionarySetValue(props, kIOSurfaceIsGlobal, kCFBooleanTrue);
#pragma clang diagnostic pop

    IOSurfaceRef surf = IOSurfaceCreate(props);
    CFRelease(props);
    if (!surf) return 0;

    GLint prevTex = 0;
    glGetIntegerv(GL_TEXTURE_BINDING_RECTANGLE, &prevTex);
    glBindTexture(GL_TEXTURE_RECTANGLE, (GLuint)texRectId);
    glTexParameteri(GL_TEXTURE_RECTANGLE, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_RECTANGLE, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_RECTANGLE, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_RECTANGLE, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);

    CGLError err = CGLTexImageIOSurface2D(
        ctx,
        GL_TEXTURE_RECTANGLE,
        GL_RGBA,
        width,
        height,
        GL_BGRA,
        GL_UNSIGNED_INT_8_8_8_8_REV,
        surf,
        0
    );
    glBindTexture(GL_TEXTURE_RECTANGLE, (GLuint)prevTex);

    if (err != kCGLNoError) {
        CFRelease(surf);
        return 0;
    }
    return (jlong)(uintptr_t)surf;
}

JNIEXPORT jint JNICALL Java_dev_csmc_client_stream_IOSurfaceNative_getSurfaceId(
        JNIEnv *env, jclass cls, jlong surfPtr) {
    (void)env;
    (void)cls;
    if (surfPtr == 0) return 0;
    return (jint)IOSurfaceGetID((IOSurfaceRef)(uintptr_t)surfPtr);
}

JNIEXPORT void JNICALL Java_dev_csmc_client_stream_IOSurfaceNative_destroy(
        JNIEnv *env, jclass cls, jlong surfPtr) {
    (void)env;
    (void)cls;
    if (surfPtr != 0) {
        CFRelease((IOSurfaceRef)(uintptr_t)surfPtr);
    }
}

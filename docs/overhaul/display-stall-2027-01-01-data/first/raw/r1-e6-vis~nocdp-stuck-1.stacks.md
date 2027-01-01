# r1-e6-vis~nocdp-stuck-1.dmp — 스레드 44개

| 스레드 | tid | 무엇 | 서 있는 곳 |
|---|---|---|---|

나머지 스레드(무엇 · 서 있는 곳 → 수):
- 그 밖 · 기다림(WaitOnAddress) → 17
- 그 밖 · 기다림(커널 객체) → 14
- 그 밖 · win32k: 메시지 기다림(이벤트 루프) → 3
- 그 밖 · win32k: PostMessageW 안 → 3
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects → 2
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion → 2
- 그 밖 · 도는 중 또는 그 밖: ntdll!NtGetContextThread → 1
- 그 밖 · win32k: win32u!NtUserGetClassName → 1
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletionEx → 1

## 스레드 0 (tid 65732)  — win32k: 메시지 기다림(이벤트 루프)
```
win32u!NtUserGetMessage
user32!GetMessageW
```

## 스레드 1 (tid 56640)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 2 (tid 37352)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 3 (tid 46868)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 4 (tid 33832)  — win32k: 메시지 기다림(이벤트 루프)
```
win32u!NtUserGetMessage
user32!GetMessageW
```

## 스레드 5 (tid 13964)  — 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects
```
ntdll!ZwWaitForMultipleObjects
KERNELBASE!WaitForMultipleObjectsEx
combase!CoWaitForMultipleHandles
combase!CLSIDFromString
combase!CLSIDFromString
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 6 (tid 30536)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 7 (tid 46152)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 8 (tid 22836)  — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion
```
ntdll!ZwRemoveIoCompletion
KERNELBASE!GetQueuedCompletionStatus
EmbeddedBrowserWebView!DllCanUnloadNow
EmbeddedBrowserWebView!DllCanUnloadNow
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!DllCanUnloadNow
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 9 (tid 45772)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 10 (tid 10832)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
```

## 스레드 11 (tid 46260)  — win32k: PostMessageW 안
```
win32u!NtUserPostMessage
user32!PostMessageW
```

## 스레드 12 (tid 57900)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
```

## 스레드 13 (tid 21508)  — 도는 중 또는 그 밖: ntdll!NtGetContextThread
```
ntdll!NtGetContextThread
ntdll!RtlVirtualUnwind2
KERNELBASE!RegQueryValueExW
```

## 스레드 14 (tid 9176)  — win32k: win32u!NtUserGetClassName
```
win32u!NtUserGetClassName
user32!GetClassNameW
```

## 스레드 15 (tid 38752)  — win32k: PostMessageW 안
```
win32u!NtUserPostMessage
user32!PostMessageW
```

## 스레드 16 (tid 58264)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 17 (tid 64516)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 18 (tid 41520)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 19 (tid 52040)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 20 (tid 43804)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 21 (tid 42548)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 22 (tid 9268)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 23 (tid 13944)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 24 (tid 17468)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 25 (tid 46676)  — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletionEx
```
ntdll!ZwRemoveIoCompletionEx
KERNELBASE!GetQueuedCompletionStatusEx
```

## 스레드 26 (tid 56768)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 27 (tid 44820)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 28 (tid 39948)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 29 (tid 66764)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 30 (tid 55236)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 31 (tid 38960)  — win32k: 메시지 기다림(이벤트 루프)
```
win32u!NtUserMsgWaitForMultipleObjectsEx
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!DllCanUnloadNow
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 32 (tid 34860)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 33 (tid 13360)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 34 (tid 7372)  — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion
```
ntdll!ZwRemoveIoCompletion
mswsock!Tcpip6_WSHGetSockaddrType
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 35 (tid 61304)  — 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects
```
ntdll!ZwWaitForMultipleObjects
KERNELBASE!WaitForMultipleObjectsEx
crypt32!I_CryptWalkAllLruCacheEntries
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 36 (tid 38768)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
```

## 스레드 37 (tid 63712)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
```

## 스레드 38 (tid 44988)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
```

## 스레드 39 (tid 67664)  — 기다림(WaitOnAddress)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
```

## 스레드 40 (tid 66132)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
mswsock!Tcpip6_WSHSetSocketInformation
ws2_32!recvfrom
```

## 스레드 41 (tid 64404)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
```

## 스레드 42 (tid 47400)  — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
```

## 스레드 43 (tid 48360)  — win32k: PostMessageW 안
```
win32u!NtUserPostMessage
user32!PostMessageW
```

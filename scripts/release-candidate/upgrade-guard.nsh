; Keep the exact uninstaller produced by the compiler without executing its
; intermediate installer. The output path is assigned by electron-builder.
!macro customHeader
  !ifdef BUILD_UNINSTALLER
    !uninstfinalize 'copy /B "%1" "${UNINSTALLER_OUT_FILE}"' = 0
  !endif
!macroend

; Local packaging only. Refuse apparent success if old program files cannot
; be removed; standard --updated / KEEP_APP_DATA semantics remain in force.
!macro LOCAL_CHECK_OLD_UNINSTALL
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Die vorhandene GlattTube-Installation konnte nicht vorbereitet werden. Installation abgebrochen."
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $R0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Die vorhandene GlattTube-Installation konnte nicht aktualisiert werden. GlattTube schliessen und erneut versuchen."
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customUnInstallCheck
  !insertmacro LOCAL_CHECK_OLD_UNINSTALL
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro LOCAL_CHECK_OLD_UNINSTALL
!macroend

!macro customInstall
  ${StdUtils.HashFile} $0 "SHA2-512" "$INSTDIR\resources\app.asar"
  ${If} $0 != "${LOCAL_EXPECTED_ASAR_SHA512}"
    MessageBox MB_OK|MB_ICONSTOP "GlattTube-Dateipruefung fehlgeschlagen (app.asar). Installation nicht erfolgreich."
    SetErrorLevel 2
    Abort
  ${EndIf}
  ${StdUtils.HashFile} $0 "SHA2-512" "$INSTDIR\GlattTube.exe"
  ${If} $0 != "${LOCAL_EXPECTED_EXE_SHA512}"
    MessageBox MB_OK|MB_ICONSTOP "GlattTube-Dateipruefung fehlgeschlagen (GlattTube.exe). Installation nicht erfolgreich."
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

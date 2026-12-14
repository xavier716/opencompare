; Windows Explorer integration for the Setup build. The Portable build is
; deliberately left out: it must not register machine-wide shell entries.

!macro customInstall
  WriteRegStr HKCR "Directory\shell\OpenCompare" "" "用 OpenCompare 比较此文件夹"
  WriteRegStr HKCR "Directory\shell\OpenCompare" "Icon" "$INSTDIR\OpenCompare.exe,0"
  WriteRegStr HKCR "Directory\shell\OpenCompare\command" "" '"$INSTDIR\OpenCompare.exe" "%1"'

  WriteRegStr HKCR "Directory\Background\shell\OpenCompare" "" "用 OpenCompare 比较此文件夹"
  WriteRegStr HKCR "Directory\Background\shell\OpenCompare" "Icon" "$INSTDIR\OpenCompare.exe,0"
  WriteRegStr HKCR "Directory\Background\shell\OpenCompare\command" "" '"$INSTDIR\OpenCompare.exe" "%V"'

  WriteRegStr HKCR "*\shell\OpenCompare" "" "用 OpenCompare 打开"
  WriteRegStr HKCR "*\shell\OpenCompare" "Icon" "$INSTDIR\OpenCompare.exe,0"
  WriteRegStr HKCR "*\shell\OpenCompare\command" "" '"$INSTDIR\OpenCompare.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCR "Directory\shell\OpenCompare"
  DeleteRegKey HKCR "Directory\Background\shell\OpenCompare"
  DeleteRegKey HKCR "*\shell\OpenCompare"
!macroend

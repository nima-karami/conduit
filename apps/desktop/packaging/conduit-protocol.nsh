; The sign-in protocol stays active when the user turns file associations off.
!macro RegisterConduitProtocol
  ReadRegStr $R7 HKCU "Software\Classes\conduit\shell\open\command" ""
  ${If} $R7 == ""
  ${OrIf} $R7 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Classes\conduit" "" "URL:Conduit"
  WriteRegStr HKCU "Software\Classes\conduit" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\conduit\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  ${EndIf}
!macroend
!macro UnregisterConduitProtocol
  ReadRegStr $R7 HKCU "Software\Classes\conduit\shell\open\command" ""
  ${If} $R7 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey HKCU "Software\Classes\conduit"
  ${EndIf}
!macroend

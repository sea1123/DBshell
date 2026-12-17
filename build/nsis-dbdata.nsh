; 升级时保护「安装目录\DBdata」里的用户数据（连接配置、SQL 历史、用户自装驱动）。
;
; 背景：0.5.1 及以前 Windows 默认把数据放在安装目录下的 DBdata，
; 而 electron-builder 的 NSIS 卸载器在升级时会 RMDir /r $INSTDIR，
; 导致升级后连接被清空、下载的达梦驱动（drivers\）也不见了。
;
; 做法：
;   1. customInit：安装器初始化时（旧版本还没被卸载）先把 DBdata 整目录复制到 %TEMP%；
;   2. customInstall：新文件装好后复制回 $INSTDIR\DBdata；
;   3. 新版本第一次启动会把 DBdata 迁移到用户目录（%APPDATA%\DBShell\dbshell-data），
;      以后升级/卸载都不会再动用户数据。
;
; 注意：只对「装过本版本之后」的升级有效；更早的版本升级到本版本时，
; 这一步由本安装器的 customInit 完成（它在旧卸载器之前执行）。

!define DBSHELL_DATA_BACKUP "$TEMP\DBShell-DBdata-backup"

!macro customInit
  ${if} ${FileExists} "$INSTDIR\DBdata\*.*"
    DetailPrint "备份用户数据（DBdata）…"
    RMDir /r "${DBSHELL_DATA_BACKUP}"
    CreateDirectory "${DBSHELL_DATA_BACKUP}"
    nsExec::ExecToLog 'xcopy /E /I /Y /Q "$INSTDIR\DBdata\*" "${DBSHELL_DATA_BACKUP}\"'
    Pop $0
  ${endif}
!macroend

!macro customInstall
  ${if} ${FileExists} "${DBSHELL_DATA_BACKUP}\*.*"
    DetailPrint "恢复用户数据（DBdata）…"
    CreateDirectory "$INSTDIR\DBdata"
    nsExec::ExecToLog 'xcopy /E /I /Y /Q "${DBSHELL_DATA_BACKUP}\*" "$INSTDIR\DBdata\"'
    Pop $0
    RMDir /r "${DBSHELL_DATA_BACKUP}"
  ${endif}
!macroend

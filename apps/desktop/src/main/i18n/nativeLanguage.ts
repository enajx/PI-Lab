import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type NativeLanguage = "en" | "zh-CN" | "ko" | "ja" | "es" | "ar" | "nb"

const codes: readonly NativeLanguage[] = ["en", "zh-CN", "ko", "ja", "es", "ar", "nb"]
const preferenceFile = "interface-language"
let currentLanguage: NativeLanguage = "en"

/** Accept only an interface language the app can display. */
export function setNativeLanguage(value: unknown): value is NativeLanguage {
  if (!codes.includes(value as NativeLanguage)) return false
  currentLanguage = value as NativeLanguage
  return true
}

/** Read the current language for native UI created in the main process. */
export function getNativeLanguage(): NativeLanguage {
  return currentLanguage
}

/** Restore a saved choice before the scheduler, menu, and notifications start. */
export function loadNativeLanguage(dataDir: string): void {
  const path = join(dataDir, preferenceFile)
  if (existsSync(path)) setNativeLanguage(readFileSync(path, "utf8").trim())
}

/** Save a renderer choice for the next process start. */
export function saveNativeLanguage(dataDir: string, value: unknown): boolean {
  if (!setNativeLanguage(value)) return false
  writeFileSync(join(dataDir, preferenceFile), currentLanguage, "utf8")
  return true
}

const translations = {
  "What’s New": ["新增功能", "새로운 기능", "新機能", "Novedades", "ما الجديد", "Nyheter"],
  "View on GitHub": [
    "在 GitHub 上查看",
    "GitHub에서 보기",
    "GitHub で見る",
    "Ver en GitHub",
    "عرض على GitHub",
    "Vis på GitHub",
  ],
  Close: ["关闭", "닫기", "閉じる", "Cerrar", "إغلاق", "Lukk"],
  "Could not load release notes from GitHub.": [
    "无法从 GitHub 加载发行说明。",
    "GitHub에서 릴리스 노트를 불러오지 못했습니다.",
    "GitHub からリリースノートを読み込めませんでした。",
    "No se pudieron cargar las notas de la versión desde GitHub.",
    "تعذر تحميل ملاحظات الإصدار من GitHub.",
    "Kunne ikke hente versjonsnotatene fra GitHub.",
  ],
  "Could not install the pilab command": [
    "无法安装 pilab 命令",
    "pilab 명령을 설치하지 못했습니다",
    "pilab コマンドをインストールできませんでした",
    "No se pudo instalar el comando pilab",
    "تعذر تثبيت أمر pilab",
    "Kunne ikke installere kommandoen pilab",
  ],
  "Could not open PI Lab": [
    "无法打开 PI Lab",
    "PI Lab을 열지 못했습니다",
    "PI Lab を開けませんでした",
    "No se pudo abrir PI Lab",
    "تعذر فتح PI Lab",
    "Kunne ikke åpne PI Lab",
  ],
  "Could not create a new project": [
    "无法创建新项目",
    "새 프로젝트를 만들지 못했습니다",
    "新しいプロジェクトを作成できませんでした",
    "No se pudo crear un proyecto nuevo",
    "تعذر إنشاء مشروع جديد",
    "Kunne ikke opprette et nytt prosjekt",
  ],
  "Could not quit PI Lab": [
    "无法退出 PI Lab",
    "PI Lab을 종료하지 못했습니다",
    "PI Lab を終了できませんでした",
    "No se pudo cerrar PI Lab",
    "تعذر إغلاق PI Lab",
    "Kunne ikke avslutte PI Lab",
  ],
  "Could not stop the PI Lab server": [
    "无法停止 PI Lab 服务器",
    "PI Lab 서버를 중지하지 못했습니다",
    "PI Lab サーバーを停止できませんでした",
    "No se pudo detener el servidor de PI Lab",
    "تعذر إيقاف خادم PI Lab",
    "Kunne ikke stoppe PI Lab-tjeneren",
  ],
  "The app remains open.": [
    "应用仍处于打开状态。",
    "앱은 열린 상태로 유지됩니다.",
    "アプリは開いたままです。",
    "La aplicación sigue abierta.",
    "لا يزال التطبيق مفتوحًا.",
    "Appen er fortsatt åpen.",
  ],
  "The PI Lab server is not reachable. It may already be stopped.": [
    "无法连接到 PI Lab 服务器。服务器可能已停止。",
    "PI Lab 서버에 연결할 수 없습니다. 이미 중지되었을 수 있습니다.",
    "PI Lab サーバーに接続できません。すでに停止している可能性があります。",
    "No se puede conectar con el servidor de PI Lab. Es posible que ya se haya detenido.",
    "تعذر الاتصال بخادم PI Lab. ربما توقف بالفعل.",
    "Får ikke kontakt med PI Lab-tjeneren. Den kan allerede ha stoppet.",
  ],
  "Stop the local PI Lab server before resetting.": [
    "请先停止本地 PI Lab 服务器，再重置。",
    "초기화하기 전에 로컬 PI Lab 서버를 중지하세요.",
    "リセットする前にローカルの PI Lab サーバーを停止してください。",
    "Detén el servidor local de PI Lab antes de restablecer la aplicación.",
    "أوقف خادم PI Lab المحلي قبل إعادة الضبط.",
    "Stopp den lokale PI Lab-serveren før tilbakestilling.",
  ],
  "The PI Lab server did not answer. Try again before resetting.": [
    "PI Lab 服务器无响应。请重试后再重置。",
    "PI Lab 서버가 응답하지 않았습니다. 초기화하기 전에 다시 시도하세요.",
    "PI Lab サーバーが応答しません。リセットする前にもう一度お試しください。",
    "El servidor de PI Lab no respondió. Vuelve a intentarlo antes de restablecer la aplicación.",
    "لم يستجب خادم PI Lab. أعد المحاولة قبل إعادة الضبط.",
    "PI Lab-serveren svarte ikke. Prøv igjen før tilbakestilling.",
  ],
  "Close the Tasks window before resetting PI Lab.": [
    "请先关闭任务窗口，再重置 PI Lab。",
    "PI Lab을 초기화하기 전에 작업 창을 닫으세요.",
    "PI Lab をリセットする前にタスクウィンドウを閉じてください。",
    "Cierra la ventana de Tareas antes de restablecer PI Lab.",
    "أغلق نافذة المهام قبل إعادة ضبط PI Lab.",
    "Lukk oppgavevinduet før du tilbakestiller PI Lab.",
  ],
  "Finish restarting PI Lab before resetting it.": [
    "请先完成 PI Lab 重启，再重置。",
    "PI Lab을 초기화하기 전에 재시작을 완료하세요.",
    "PI Lab の再起動が終わってからリセットしてください。",
    "Espera a que PI Lab termine de reiniciarse antes de restablecerlo.",
    "انتظر حتى تكتمل إعادة تشغيل PI Lab قبل إعادة ضبطه.",
    "Vent til PI Lab er startet på nytt før du tilbakestiller det.",
  ],
  "Reset PI Lab": [
    "重置 PI Lab",
    "PI Lab 초기화",
    "PI Lab をリセット",
    "Restablecer PI Lab",
    "إعادة ضبط PI Lab",
    "Tilbakestill PI Lab",
  ],
  Cancel: ["取消", "취소", "キャンセル", "Cancelar", "إلغاء", "Avbryt"],
  "Reset and restart": [
    "重置并重启",
    "초기화 후 재시작",
    "リセットして再起動",
    "Restablecer y reiniciar",
    "إعادة الضبط وإعادة التشغيل",
    "Tilbakestill og start på nytt",
  ],
  "PI Lab will restart with the setup wizard. It will move settings, the project list, saved chats, routines, machine connections and saved credentials to a local backup. Project files, remote machines and CLI sign-ins stay unchanged.":
    [
      "PI Lab 将重新启动并打开设置向导。设置、项目记录、已保存的聊天、例程、机器连接和已保存的凭据将移至本地备份。项目文件、远程机器和命令行登录状态保持不变。",
      "PI Lab이 설정 마법사로 다시 시작됩니다. 설정, 프로젝트 목록, 저장된 채팅, 루틴, 기기 연결 및 저장된 인증 정보가 로컬 백업으로 이동합니다. 프로젝트 파일, 원격 기기 및 CLI 로그인은 그대로 유지됩니다.",
      "PI Lab が再起動し、設定ウィザードが開きます。設定、プロジェクト一覧、保存済みのチャット、ルーチン、マシン接続、保存済みの認証情報をローカルバックアップに移します。プロジェクトファイル、リモートマシン、CLI のログイン状態は変わりません。",
      "PI Lab se reiniciará con el asistente de configuración. Moverá tus ajustes, lista de proyectos, chats guardados, rutinas, conexiones y credenciales guardadas a una copia local. Tus archivos, equipos remotos y sesiones de CLI no cambiarán.",
      "سيُعاد تشغيل PI Lab مع معالج الإعداد. ستُنقل الإعدادات وقائمة المشاريع والمحادثات المحفوظة والإجراءات الدورية واتصالات الأجهزة وبيانات الاعتماد المحفوظة إلى نسخة احتياطية محلية. ستبقى ملفات المشاريع والأجهزة البعيدة وتسجيلات الدخول في سطر الأوامر كما هي.",
      "PI Lab starter på nytt med oppsettsveiviseren. Innstillinger, prosjektlisten, lagrede samtaler, rutiner, maskintilkoblinger og lagrede påloggingsopplysninger flyttes til en lokal sikkerhetskopi. Prosjektfiler, eksterne maskiner og CLI-pålogginger blir ikke endret.",
    ],
  "Local backup": [
    "本地备份",
    "로컬 백업",
    "ローカルバックアップ",
    "Copia de seguridad local",
    "نسخة احتياطية محلية",
    "Lokal sikkerhetskopi",
  ],
  "Close agents, terminals, notebooks and background jobs before resetting PI Lab.": [
    "请先关闭智能体、终端、笔记本和后台任务，再重置 PI Lab。",
    "PI Lab을 초기화하기 전에 에이전트, 터미널, 노트북 및 백그라운드 작업을 종료하세요.",
    "PI Lab をリセットする前にエージェント、ターミナル、ノートブック、バックグラウンドジョブを終了してください。",
    "Cierra los agentes, terminales, cuadernos y tareas en segundo plano antes de restablecer PI Lab.",
    "أغلق الوكلاء والطرفيات ودفاتر الملاحظات والمهام الخلفية قبل إعادة ضبط PI Lab.",
    "Lukk agenter, terminaler, notatbøker og bakgrunnsjobber før du tilbakestiller PI Lab.",
  ],
  "PI Lab database could not be opened": [
    "无法打开 PI Lab 数据库",
    "PI Lab 데이터베이스를 열 수 없습니다",
    "PI Lab データベースを開けませんでした",
    "No se pudo abrir la base de datos de PI Lab",
    "تعذر فتح قاعدة بيانات PI Lab",
    "Kunne ikke åpne PI Lab-databasen",
  ],
  File: ["文件", "파일", "ファイル", "Archivo", "ملف", "Fil"],
  Edit: ["编辑", "편집", "編集", "Editar", "تحرير", "Rediger"],
  View: ["视图", "보기", "表示", "Ver", "عرض", "Vis"],
  Window: ["窗口", "윈도우", "ウィンドウ", "Ventana", "نافذة", "Vindu"],
  "About PI Lab": [
    "关于 PI Lab",
    "PI Lab 정보",
    "PI Lab について",
    "Acerca de PI Lab",
    "حول PI Lab",
    "Om PI Lab",
  ],
  "Check for Updates…": [
    "检查更新…",
    "업데이트 확인…",
    "アップデートを確認…",
    "Buscar actualizaciones…",
    "التحقق من التحديثات…",
    "Se etter oppdateringer…",
  ],
  "What’s New…": ["新增功能…", "새로운 기능…", "新機能…", "Novedades…", "ما الجديد…", "Nyheter…"],
  "Set Up 'pilab' for Terminal…": [
    "为终端设置 pilab…",
    "터미널용 pilab 설정…",
    "ターミナル用の pilab を設定…",
    "Configurar pilab para la terminal…",
    "إعداد pilab للطرفية…",
    "Sett opp pilab for Terminal…",
  ],
  "Hide PI Lab": [
    "隐藏 PI Lab",
    "PI Lab 가리기",
    "PI Lab を隠す",
    "Ocultar PI Lab",
    "إخفاء PI Lab",
    "Skjul PI Lab",
  ],
  "Hide Others": [
    "隐藏其他",
    "다른 앱 가리기",
    "ほかを隠す",
    "Ocultar los demás",
    "إخفاء الآخرين",
    "Skjul andre",
  ],
  "Show All": ["显示全部", "모두 보기", "すべてを表示", "Mostrar todo", "إظهار الكل", "Vis alle"],
  "Quit PI Lab": [
    "退出 PI Lab",
    "PI Lab 종료",
    "PI Lab を終了",
    "Salir de PI Lab",
    "إنهاء PI Lab",
    "Avslutt PI Lab",
  ],
  Undo: ["撤销", "실행 취소", "取り消す", "Deshacer", "تراجع", "Angre"],
  Redo: ["重做", "다시 실행", "やり直す", "Rehacer", "إعادة", "Gjør om"],
  Cut: ["剪切", "잘라내기", "切り取り", "Cortar", "قص", "Klipp ut"],
  Copy: ["复制", "복사", "コピー", "Copiar", "نسخ", "Kopier"],
  Paste: ["粘贴", "붙여넣기", "貼り付け", "Pegar", "لصق", "Lim inn"],
  "Paste and Match Style": [
    "粘贴并匹配样式",
    "스타일에 맞춰 붙여넣기",
    "スタイルを合わせて貼り付け",
    "Pegar con el mismo estilo",
    "لصق ومطابقة النمط",
    "Lim inn og tilpass stil",
  ],
  Delete: ["删除", "삭제", "削除", "Eliminar", "حذف", "Slett"],
  "Select All": ["全选", "모두 선택", "すべてを選択", "Seleccionar todo", "تحديد الكل", "Merk alt"],
  Reload: ["重新加载", "새로고침", "再読み込み", "Recargar", "إعادة تحميل", "Last inn på nytt"],
  "Force Reload": [
    "强制重新加载",
    "강력 새로고침",
    "強制再読み込み",
    "Forzar recarga",
    "فرض إعادة التحميل",
    "Tving ny innlasting",
  ],
  "Toggle Developer Tools": [
    "切换开发者工具",
    "개발자 도구 전환",
    "開発者ツールを切り替え",
    "Alternar herramientas de desarrollo",
    "تبديل أدوات المطور",
    "Vis eller skjul utviklerverktøy",
  ],
  "Actual Size": [
    "实际大小",
    "실제 크기",
    "実際のサイズ",
    "Tamaño real",
    "الحجم الفعلي",
    "Faktisk størrelse",
  ],
  "Zoom In": ["放大", "확대", "拡大", "Ampliar", "تكبير", "Zoom inn"],
  "Zoom Out": ["缩小", "축소", "縮小", "Reducir", "تصغير", "Zoom ut"],
  "Toggle Full Screen": [
    "切换全屏",
    "전체 화면 전환",
    "フルスクリーンを切り替え",
    "Alternar pantalla completa",
    "تبديل ملء الشاشة",
    "Slå fullskjerm av eller på",
  ],
  Minimize: ["最小化", "최소화", "最小化", "Minimizar", "تصغير النافذة", "Minimer"],
  Zoom: ["缩放", "확대/축소", "ズーム", "Zoom", "تكبير النافذة", "Zoom"],
  "Bring All to Front": [
    "全部置于最前",
    "모두 앞으로 가져오기",
    "すべてを手前に移動",
    "Traer todo al frente",
    "إحضار الكل إلى المقدمة",
    "Flytt alle fremst",
  ],
  Replace: ["替换", "바꾸기", "置き換える", "Reemplazar", "استبدال", "Erstatt"],
  Skip: ["跳过", "건너뛰기", "スキップ", "Omitir", "تخطي", "Hopp over"],
  "This file already exists on the other machine. Replace it?": [
    "此文件已存在于另一台机器上。要替换吗？",
    "이 파일은 다른 컴퓨터에 이미 있습니다. 바꿀까요?",
    "このファイルは別のマシンにすでにあります。置き換えますか？",
    "Este archivo ya existe en la otra máquina. ¿Reemplazarlo?",
    "هذا الملف موجود بالفعل على الجهاز الآخر. هل تريد استبداله؟",
    "Denne filen finnes allerede på den andre maskinen. Vil du erstatte den?",
  ],
  "Routine started": [
    "例程已启动",
    "루틴가 시작됨",
    "ルーチンを開始しました",
    "Rutina iniciada",
    "بدأ الروتين",
    "Rutine startet",
  ],
  "Routine completed": [
    "例程已完成",
    "루틴가 완료됨",
    "ルーチンが完了しました",
    "Rutina completada",
    "اكتمل الروتين",
    "Rutine fullført",
  ],
  "Routine failed": [
    "例程失败",
    "루틴가 실패함",
    "ルーチンが失敗しました",
    "Error en la rutina",
    "فشل الروتين",
    "Rutine mislyktes",
  ],
  "Terminal command finished": [
    "终端命令已完成",
    "터미널 명령이 완료됨",
    "ターミナルのコマンドが完了しました",
    "Comando de terminal terminado",
    "انتهى أمر الطرفية",
    "Terminalkommando fullført",
  ],
  "Agent needs input": [
    "智能体需要输入",
    "에이전트에 입력이 필요함",
    "エージェントへの入力が必要です",
    "El agente necesita una respuesta",
    "الوكيل يحتاج إلى إدخال",
    "Agenten trenger svar",
  ],
  "Agent finished its turn": [
    "智能体已完成本轮",
    "에이전트가 차례를 마침",
    "エージェントの応答が完了しました",
    "El agente terminó su turno",
    "أكمل الوكيل دوره",
    "Agenten er ferdig med sin tur",
  ],
  permission: ["权限", "권한", "許可", "permiso", "إذن", "tillatelse"],
  "an answer": ["回答", "답변", "回答", "una respuesta", "إجابة", "et svar"],
  "your next instruction": [
    "您的下一条指令",
    "다음 지시",
    "次の指示",
    "tu siguiente instrucción",
    "تعليماتك التالية",
    "din neste instruksjon",
  ],
  "non-interactive": [
    "非交互",
    "비대화형",
    "非対話",
    "no interactivo",
    "غير التفاعلي",
    "ikke-interaktiv",
  ],
  chat: ["聊天", "채팅", "チャット", "chat", "الدردشة", "chat"],
} as const

export type NativeText = keyof typeof translations
const translatedCodes = ["zh-CN", "ko", "ja", "es", "ar", "nb"] as const

/** Translate an app-owned menu label or notification phrase. */
export function nativeText(english: NativeText): string {
  if (currentLanguage === "en") return english
  const index = translatedCodes.indexOf(currentLanguage)
  return translations[english][index] ?? english
}

/** Format app-owned notification bodies while preserving user-provided names. */
export function nativeNotificationBody(
  kind: "terminalReady" | "agentWaiting" | "agentReady" | "workflowStarted" | "workflowCompleted",
  name: string,
  detail?: NativeText,
): string {
  switch (currentLanguage) {
    case "zh-CN":
      if (kind === "terminalReady") return `${name} 已准备好接收下一条命令`
      if (kind === "agentWaiting")
        return `${name} 正在等待${nativeText(detail ?? "your next instruction")}`
      if (kind === "agentReady") return `${name} 已准备好接收您的下一条指令`
      if (kind === "workflowStarted")
        return `${name} 已在${nativeText(detail ?? "non-interactive")}模式下启动`
      return `${name} 已完成`
    case "ko":
      if (kind === "terminalReady") return `${name}에서 다음 명령을 입력할 수 있습니다`
      if (kind === "agentWaiting")
        return `${name}이(가) ${nativeText(detail ?? "your next instruction")}을(를) 기다리고 있습니다`
      if (kind === "agentReady") return `${name}이(가) 다음 지시를 받을 준비가 되었습니다`
      if (kind === "workflowStarted")
        return `${name}이(가) ${nativeText(detail ?? "non-interactive")} 모드로 시작되었습니다`
      return `${name}이(가) 완료되었습니다`
    case "ja":
      if (kind === "terminalReady") return `${name} は次のコマンドを受け付けられます`
      if (kind === "agentWaiting")
        return `${name} は${nativeText(detail ?? "your next instruction")}を待っています`
      if (kind === "agentReady") return `${name} は次の指示を受け付けられます`
      if (kind === "workflowStarted")
        return `${name} を${nativeText(detail ?? "non-interactive")}モードで開始しました`
      return `${name} が完了しました`
    case "es":
      if (kind === "terminalReady") return `${name} está listo para el siguiente comando`
      if (kind === "agentWaiting")
        return `${name} espera ${nativeText(detail ?? "your next instruction")}`
      if (kind === "agentReady") return `${name} está listo para tu siguiente instrucción`
      if (kind === "workflowStarted")
        return `${name} comenzó en modo ${nativeText(detail ?? "non-interactive")}`
      return `${name} se completó`
    case "ar":
      if (kind === "terminalReady") return `${name} جاهز للأمر التالي`
      if (kind === "agentWaiting")
        return `${name} ينتظر ${nativeText(detail ?? "your next instruction")}`
      if (kind === "agentReady") return `${name} جاهز لتعليماتك التالية`
      if (kind === "workflowStarted")
        return `بدأ ${name} في وضع ${nativeText(detail ?? "non-interactive")}`
      return `اكتمل ${name}`
    case "nb":
      if (kind === "terminalReady") return `${name} er klar for neste kommando`
      if (kind === "agentWaiting")
        return `${name} venter på ${nativeText(detail ?? "your next instruction")}`
      if (kind === "agentReady") return `${name} er klar for din neste instruksjon`
      if (kind === "workflowStarted")
        return `${name} startet i ${nativeText(detail ?? "non-interactive")} modus`
      return `${name} er fullført`
    case "en":
      if (kind === "terminalReady") return `${name} is ready for the next command`
      if (kind === "agentWaiting")
        return `${name} is waiting for ${detail ?? "your next instruction"}`
      if (kind === "agentReady") return `${name} is ready for your next instruction`
      if (kind === "workflowStarted")
        return `${name} started in ${detail ?? "non-interactive"} mode`
      return `${name} completed`
  }
}

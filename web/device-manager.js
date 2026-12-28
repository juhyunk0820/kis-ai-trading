// Keep the form outside the desk's frequent snapshot renders. A navigation or
// logout invalidates pending responses, including responses from an old owner.
const desktopManager = (() => {
  const el = id => document.getElementById("dm"+id);
  const root = document.getElementById("deviceManager");
  const profilePath = "/api/desktop-login-id", devicesPath = "/api/desktop-sessions";
  const when = new Intl.DateTimeFormat("ko-KR",{
    dateStyle:"short",timeStyle:"short",hour12:false,timeZone:"Asia/Seoul",
  });
  let generation = 0, active = false, busy = false, pending = null, loginId = null;
  function status(message, error = false) {
    el("Status").textContent = message;
    el("Status").classList.toggle("dm-error",error);
  }
  function lock(value) {
    busy = value;
    for (const button of root.querySelectorAll("button")) button.disabled = value;
    el("Password").disabled = value;
    el("Id").disabled = value;
  }
  function cancel() {
    pending = null;
    el("Form").hidden = true;
    el("Password").value = "";
    el("Id").value = "";
    el("Prompt").textContent = "";
    status("");
  }
  function reset() {
    generation++;
    active = false;
    root.hidden = true;
    loginId = null;
    cancel();
    lock(false);
    el("LoginId").textContent = "";
    el("Notice").textContent = "";
    el("List").replaceChildren();
    el("Devices").hidden = true;
    el("Count").textContent = "";
  }
  function confirmAction(action) {
    if (busy || !active) return;
    cancel();
    pending = action;
    const edit = action.type === "edit";
    el("IdField").hidden = !edit;
    el("Id").required = edit;
    el("Id").value = edit ? loginId || "" : "";
    el("Prompt").textContent = edit
      ? loginId ? "아이디를 바꾸면 모든 Windows 앱에서 다시 로그인해야 합니다." : "웹 로그인에 쓰는 오너 비밀번호로 앱 아이디를 등록하세요."
      : (action.id ? action.label : "모든 Windows 기기") + "에서 로그아웃하고 자동 로그인을 해제합니다.";
    el("Confirm").textContent = edit ? (loginId ? "아이디 변경" : "아이디 등록") : "로그인 해제";
    el("Form").hidden = false;
    el(edit ? "Id" : "Password").focus();
  }
  function deviceRow(device) {
    const label = "Windows · " + device.id.slice(0,8);
    const row = document.createElement("li"), name = document.createElement("strong");
    const times = document.createElement("small"), remove = document.createElement("button");
    name.textContent = label;
    times.textContent = "등록 " + when.format(device.createdAt) + " · 최근 로그인 " + when.format(device.lastUsedAt) +
      " · 만료 " + when.format(device.expiresAt) + " KST";
    remove.textContent = "해제";
    remove.setAttribute("aria-label",label + " 해제");
    remove.type = "button";
    remove.onclick = () => confirmAction({type:"revoke",id:device.id,label});
    row.append(name,times,remove);
    return row;
  }
  async function load(message = "") {
    if (!active || busy) return;
    cancel();
    const id = ++generation;
    lock(true);
    status("앱 로그인 설정 확인 중…");
    try {
      const [profile,devices] = await Promise.all([request(profilePath),request(devicesPath)]);
      if (!active || id !== generation) return;
      loginId = profile.loginId;
      el("LoginId").textContent = loginId || "미등록";
      el("Edit").textContent = loginId ? "아이디 변경" : "아이디 등록";
      const count = devices.sessions.length;
      el("Notice").textContent = !loginId ? "아이디를 등록하면 Windows 앱에서 오너 비밀번호와 함께 사용할 수 있습니다."
        : count ? "자동 로그인은 처음 로그인한 날부터 최대 7일간 유지됩니다." : "자동 로그인을 사용하는 기기가 없습니다.";
      el("Count").textContent = "자동 로그인 기기 " + count + "대";
      el("Devices").hidden = count === 0;
      el("List").replaceChildren(...devices.sessions.map(deviceRow));
      lock(false);
      status(message);
    } catch {
      if (!active || id !== generation) return;
      lock(false);
      el("Edit").disabled = true;
      el("LoginId").textContent = "확인 대기";
      el("Devices").hidden = true;
      el("List").replaceChildren();
      el("Notice").textContent = "";
      status((message ? message+" " : "")+"설정을 읽을 수 없습니다. 새로고침해 주세요.",true);
    }
  }
  el("Edit").onclick = () => confirmAction({type:"edit"});
  el("Reload").onclick = () => load();
  el("Cancel").onclick = cancel;
  el("All").onclick = () => confirmAction({type:"revoke"});
  el("Form").onsubmit = async event => {
    event.preventDefault();
    if (!pending || busy || !active) return;
    const edit = pending.type === "edit", id = generation;
    const next = el("Id").value.trim();
    if (edit && (!/^[가-힣a-zA-Z0-9._-]{3,32}$/u.test(next) || next===loginId)) {
      el("Password").value = "";
      status(next===loginId ? "현재 아이디와 같습니다." : "아이디 형식을 확인하세요.",true);
      return;
    }
    const payload = edit ? {loginId:next} : pending.id ? {id:pending.id} : {revokeAll:true};
    lock(true);
    status("확인 중…");
    try {
      const task = request(edit ? profilePath : devicesPath,{...payload,password:el("Password").value});
      el("Password").value = "";
      await task;
      if (!active || id !== generation) return;
      lock(false);
      await load(edit ? "앱 아이디를 저장했습니다." : "기기 로그인을 해제했습니다.");
    } catch (error) {
      if (!active || id !== generation) return;
      el("Password").value = "";
      lock(false);
      status(error.status ? error.message : "설정 변경 결과를 확인할 수 없습니다. 새로고침해 주세요.",true);
    }
  };
  function show(page,snapshot) {
    const visible = page === "account" && snapshot?.canManageStrategy === true;
    if (visible === active) return;
    if (!visible) return reset();
    active = true;
    root.hidden = false;
    return load();
  }
  return {show,reset};
})();

const admin = location.pathname === "/admin" || location.pathname.startsWith("/admin/");

// 管理后台不启动画布所需的存储、网络与插件运行时，只加载独立的登录与配置界面。
if (admin) {
    void import("./bootstrap-admin").catch((error) => {
        console.error("[admin] startup failed", error);
        showStartupError("暂时无法打开管理后台。请确认服务端正在运行，然后刷新重试。");
    });
} else {
    void import("@infinite-canvas/workbench/startup/browser")
        .then(({ startBrowser }) => startBrowser())
        .then(() => import("./bootstrap"))
        .catch((error) => {
            console.error("[web] startup failed", error);
            showStartupError("暂时无法打开画布。请确认浏览器允许保存网站数据，然后重试。");
        });
}

function showStartupError(message: string) {
    const root = document.getElementById("root")!;
    root.textContent = message;
    const button = document.createElement("button");
    button.textContent = "重试";
    button.onclick = () => location.reload();
    root.append(button);
}

// Native window for Pani Shell: Qt WebEngine (already on KDE), run by panishell.py via qml6.
import QtQuick
import QtQuick.Window
import QtWebEngine

Window {
    width: 1440; height: 900
    // Wayland app id = "<domain>.qml6" = "panishell.qml6", must be set before the window first shows.
    // Matches ~/.local/share/applications/panishell.qml6.desktop -> taskbar icon + name.
    visible: false
    Component.onCompleted: { Qt.application.domain = "panishell"; visible = true }
    title: "Pani Shell"
    color: "#0f1014"

    WebEngineView {
        anchors.fill: parent
        url: "http://localhost:8765/"
        // persistent profile so the page's remembered view (All/Anime/...) survives restarts
        profile: WebEngineProfile { storageName: "panishell"; offTheRecord: false }
        // MAL / IMDb links open in your normal browser
        onNewWindowRequested: request => Qt.openUrlExternally(request.requestedUrl)
    }
}

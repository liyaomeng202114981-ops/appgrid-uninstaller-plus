UUID := appgrid-uninstaller-plus@lym.local
DIST := dist
ZIP := $(DIST)/uninstall-hub.zip

.PHONY: all pack clean
all: pack

pack:
	rm -rf $(DIST)
	mkdir -p $(DIST)
	gnome-extensions pack --force --out-dir $(DIST) \
	  --extra-source=appGridMenu.js \
	  --extra-source=detector.js \
	  --extra-source=dialog.js \
	  --extra-source=uninstaller.js \
	  --extra-source=util.js \
	  --extra-source=wine.js \
	  --extra-source=README.md \
	  --extra-source=LICENSE \
	  --extra-source=locale \
	  .
	mv $(DIST)/$(UUID).shell-extension.zip $(ZIP)

clean:
	rm -rf $(DIST)

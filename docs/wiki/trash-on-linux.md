# The trash on Linux

On Linux, Modbench sends files to the trash through `gio trash`. When gio cannot trash a file, Modbench refuses the gesture and keeps the file.

## A file on another volume

gio trashes a file on the volume of your home folder into the trash in your home folder. gio trashes a file on another volume into a folder at the mount point of that volume, such as `/mnt/games`. The folder is one of these:

- `.Trash-<uid>`, a folder that you own.
- `.Trash/<uid>`, in a `.Trash` folder that has the sticky bit set.

`<uid>` is your user ID, which `id -u` gives. gio makes `.Trash-<uid>` when you can write to the mount point. When root owns the mount point, as it often does for a volume in fstab, make the folder once as root:

```bash
sudo install -d -m 700 -o "$(id -u)" -g "$(id -g)" "/mnt/games/.Trash-$(id -u)"
```

## A system internal mount

gio trashes nothing on a system internal mount, such as a tmpfs or overlay volume, or a volume mounted with the `x-gvfs-notrash` option. Keep your instance on another volume.

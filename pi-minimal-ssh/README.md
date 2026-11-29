# pi-minimal-ssh

Execute ssh commands.

## Usage

Type `/ssh hostname`. It will just read your .ssh/config.

Note that it will require some ssh settings, namely:

```
    ControlMaster auto
    ControlPath ~/.ssh/cm-%C
    ControlPersist 5m
```

If your `hostname` doesn't have these things or some `X11` or `localforward` configurations, it will ask you whether you may want to create another config for agent.

## Memo

The extension can maintain some remote-specific memo.


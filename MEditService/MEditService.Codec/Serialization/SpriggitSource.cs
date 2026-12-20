namespace MEditService.Codec.Serialization;

/// <summary>The block Spriggit writes into a plugin header's file: the serializer names it after this type, so the name
/// and the properties are Spriggit's.</summary>
public sealed class SpriggitSource
{
    public string PackageName { get; set; } = string.Empty;
    public string Version { get; set; } = string.Empty;
}

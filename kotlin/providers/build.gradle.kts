import groovy.json.JsonOutput
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.targets.js.nodejs.NodeJsEnvSpec
import org.jetbrains.kotlin.gradle.targets.js.nodejs.NodeJsPlugin

plugins {
  alias(libs.plugins.kotlin.multiplatform)
  alias(libs.plugins.kotlin.serialization)
}

plugins.withType<NodeJsPlugin> {
  the<NodeJsEnvSpec>().download = false
}

tasks.withType<AbstractTestTask>().configureEach {
  inputs.dir("src/commonTest/golden").withPathSensitivity(PathSensitivity.RELATIVE)
}

@CacheableTask
abstract class EmbedProviderCatalog : DefaultTask() {
  @get:InputFile
  @get:PathSensitive(PathSensitivity.NONE)
  abstract val catalog: RegularFileProperty

  @get:OutputDirectory
  abstract val sources: DirectoryProperty

  @TaskAction
  fun embed() {
    val literal = JsonOutput.toJson(catalog.get().asFile.readText()).replace("$", "\\$")
    sources.file("ProviderCatalogJson.kt").get().asFile.writeText(
      "package dev.marzahn.regent.providers\n\ninternal fun providerCatalogJson(): String = $literal\n",
    )
  }
}

val embedProviderCatalog by tasks.registering(EmbedProviderCatalog::class) {
  catalog = layout.projectDirectory.file("src/commonMain/resources/provider-catalog.json")
  sources = layout.buildDirectory.dir("generated/providerCatalog")
}

kotlin {
  explicitApi()

  jvm {
    compilerOptions {
      jvmTarget = JvmTarget.JVM_17
      freeCompilerArgs.add("-Xjdk-release=17")
    }
  }

  js {
    outputModuleName = "providers"
    nodejs()
    useEsModules()
    binaries.library()
    generateTypeScriptDefinitions()
    compilerOptions {
      target = "es2015"
    }
  }

  sourceSets {
    commonMain {
      kotlin.srcDir(embedProviderCatalog)
      dependencies {
        api(libs.kotlinx.serialization.json)
      }
    }
    commonTest.dependencies {
      implementation(libs.kotlin.test)
    }
  }
}
